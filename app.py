import json
import os
import tempfile
import re
import requests
import redis
from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS
from Bio.PDB import PDBParser, MMCIFParser, Select, DSSP
from Bio.PDB.SSBuilder import SSBuilder
from Bio.PDB.PDBExceptions import PDBIOException, PDBConstructionException

class InvalidPDBError(Exception):
    pass

app = Flask(__name__, static_folder='static', static_url_path='')
CORS(app)

REDIS_HOST = os.environ.get('REDIS_HOST', 'localhost')
REDIS_PORT = int(os.environ.get('REDIS_PORT', 6379))
REDIS_DB = int(os.environ.get('REDIS_DB', 0))
CACHE_EXPIRE = int(os.environ.get('CACHE_EXPIRE', 86400))

try:
    redis_client = redis.Redis(host=REDIS_HOST, port=REDIS_PORT, db=REDIS_DB, decode_responses=True)
    redis_client.ping()
    USE_REDIS = True
except (redis.ConnectionError, Exception):
    USE_REDIS = False
    print('Warning: Redis not available, caching disabled')

PDB_BASE_URL = 'https://files.rcsb.org/download/{pdb_id}.pdb'
CIF_BASE_URL = 'https://files.rcsb.org/download/{pdb_id}.cif'

ELEMENT_COLORS = {
    'H': '#FFFFFF', 'C': '#909090', 'N': '#3050F8', 'O': '#FF0D0D',
    'F': '#90E050', 'P': '#FF8000', 'S': '#FFFF30', 'CL': '#1FF01F',
    'BR': '#A62929', 'I': '#940094', 'FE': '#E06633', 'CA': '#3DFF00',
    'NA': '#AB5CF2', 'K': '#8F40D4', 'MG': '#8AFF00', 'ZN': '#7D80B0',
    'CU': '#C88033', 'MN': '#9C7AC7', 'NI': '#50D050', 'CO': '#F090A0'
}

ATOM_MASSES = {
    'H': 1.008, 'C': 12.011, 'N': 14.007, 'O': 15.999, 'F': 18.998,
    'P': 30.974, 'S': 32.06, 'CL': 35.45, 'BR': 79.904, 'I': 126.904,
    'FE': 55.845, 'CA': 40.078, 'NA': 22.99, 'K': 39.098, 'MG': 24.305,
    'ZN': 65.38, 'CU': 63.546, 'MN': 54.938, 'NI': 58.693, 'CO': 58.933
}

def get_cache_key(pdb_id):
    return f'pdb:{pdb_id.lower()}'

def get_info_cache_key(pdb_id):
    return f'pdb_info:{pdb_id.lower()}'

def get_cached_data(pdb_id):
    if not USE_REDIS:
        return None
    key = get_cache_key(pdb_id)
    data = redis_client.get(key)
    if data:
        return json.loads(data)
    return None

def set_cached_data(pdb_id, data):
    if not USE_REDIS:
        return
    key = get_cache_key(pdb_id)
    redis_client.setex(key, CACHE_EXPIRE, json.dumps(data))

def get_cached_info(pdb_id):
    if not USE_REDIS:
        return None
    key = get_info_cache_key(pdb_id)
    data = redis_client.get(key)
    if data:
        return json.loads(data)
    return None

def set_cached_info(pdb_id, data):
    if not USE_REDIS:
        return
    key = get_info_cache_key(pdb_id)
    redis_client.setex(key, CACHE_EXPIRE, json.dumps(data))

def parse_pdb_headers(filepath, suffix):
    info = {
        'resolution': None,
        'experiment_method': None,
        'deposition_date': None,
        'title': None,
        'organism': None
    }
    
    if suffix == '.pdb':
        try:
            with open(filepath, 'r') as f:
                for line in f:
                    if line.startswith('HEADER'):
                        info['experiment_method'] = line[10:50].strip() or None
                        date_str = line[50:59].strip()
                        if date_str:
                            info['deposition_date'] = date_str
                    elif line.startswith('TITLE'):
                        title_part = line[10:].strip()
                        if info['title']:
                            info['title'] += ' ' + title_part
                        else:
                            info['title'] = title_part
                    elif line.startswith('REMARK   2 RESOLUTION.'):
                        match = re.search(r'([\d.]+)\s*ANGSTROMS', line)
                        if match:
                            info['resolution'] = float(match.group(1))
                    elif line.startswith('SOURCE') and 'ORGANISM' in line:
                        match = re.search(r'ORGANISM_SCIENTIFIC:\s*([^;]+)', line)
                        if match:
                            info['organism'] = match.group(1).strip()
                    elif line.startswith('EXPDTA'):
                        info['experiment_method'] = line[6:].strip() or info['experiment_method']
        except Exception:
            pass
    
    return info

def calculate_molecule_info(structure):
    num_models = 0
    num_chains = 0
    num_residues = 0
    num_atoms = 0
    total_mass = 0.0
    chains = []
    residues_set = set()
    
    for model in structure:
        num_models += 1
        for chain in model:
            num_chains += 1
            chains.append(chain.get_id())
            for residue in chain:
                res_id = residue.get_id()
                if res_id[0] == ' ':
                    num_residues += 1
                    residues_set.add(residue.get_resname())
                for atom in residue:
                    num_atoms += 1
                    element = atom.element.upper()
                    total_mass += ATOM_MASSES.get(element, 0.0)
    
    return {
        'num_models': num_models,
        'num_chains': num_chains,
        'num_residues': num_residues,
        'num_atoms': num_atoms,
        'molecular_weight': round(total_mass, 2),
        'chains': chains,
        'unique_residues': sorted(list(residues_set))
    }

def get_pdb_info(pdb_id):
    pdb_id = pdb_id.strip()
    
    if not pdb_id:
        raise InvalidPDBError('PDB ID 不能为空')
    
    if not re.match(r'^[A-Za-z0-9]{1,4}$', pdb_id):
        raise InvalidPDBError('PDB ID 格式不正确，应为 1-4 位字母或数字')
    
    cached = get_cached_info(pdb_id)
    if cached:
        return cached
    
    filepath, suffix = download_pdb(pdb_id)
    if not filepath:
        raise InvalidPDBError(f'未找到 PDB ID "{pdb_id.upper()}"，请检查输入是否正确')
    
    try:
        headers = parse_pdb_headers(filepath, suffix)
        
        if suffix == '.pdb':
            parser = PDBParser(QUIET=True)
        else:
            parser = MMCIFParser(QUIET=True)
        
        structure = parser.get_structure(pdb_id, filepath)
        mol_info = calculate_molecule_info(structure)
        
        result = {
            'pdb_id': pdb_id.upper(),
            **headers,
            **mol_info
        }
        
        set_cached_info(pdb_id, result)
        return result
    except (PDBIOException, PDBConstructionException) as e:
        raise InvalidPDBError(f'PDB 文件解析失败: {str(e)}')
    finally:
        if filepath and os.path.exists(filepath):
            os.unlink(filepath)

def download_pdb(pdb_id):
    pdb_id = pdb_id.lower()
    urls = [
        PDB_BASE_URL.format(pdb_id=pdb_id),
        CIF_BASE_URL.format(pdb_id=pdb_id)
    ]
    
    for url in urls:
        try:
            response = requests.get(url, timeout=30)
            if response.status_code == 200:
                suffix = '.pdb' if 'pdb' in url else '.cif'
                fd, path = tempfile.mkstemp(suffix=suffix)
                with os.fdopen(fd, 'w') as f:
                    f.write(response.text)
                return path, suffix
        except Exception:
            continue
    return None, None

def calculate_bonds(structure):
    bonds = []
    atoms = []
    atom_map = {}
    
    for model in structure:
        for chain in model:
            for residue in chain:
                for atom in residue:
                    atom_info = {
                        'id': atom.get_serial_number(),
                        'name': atom.get_name(),
                        'element': atom.element.upper(),
                        'coord': atom.get_coord().tolist(),
                        'residue': residue.get_resname(),
                        'residue_id': residue.get_id()[1],
                        'chain': chain.get_id(),
                        'bfactor': atom.get_bfactor(),
                        'ss': 'coil'
                    }
                    atoms.append(atom_info)
                    atom_map[atom.get_serial_number()] = len(atoms) - 1
    
    for i, atom1 in enumerate(atoms):
        coord1 = atom1['coord']
        for j in range(i + 1, len(atoms)):
            atom2 = atoms[j]
            coord2 = atom2['coord']
            dist_sq = sum((c1 - c2) ** 2 for c1, c2 in zip(coord1, coord2))
            if dist_sq < 2.0 * 2.0 and dist_sq > 0.1:
                bonds.append({'from': atom1['id'], 'to': atom2['id']})
    
    return atoms, bonds

def parse_secondary_structure(structure, atoms):
    ss_map = {}
    try:
        for model in structure:
            dssp = DSSP(model, 'ignored')
            for key in dssp:
                ss_code = dssp[key][2]
                res_id = key[1][1]
                chain_id = key[0]
                if ss_code in ('H', 'G', 'I'):
                    ss = 'helix'
                elif ss_code in ('E', 'B'):
                    ss = 'sheet'
                else:
                    ss = 'coil'
                ss_map[(chain_id, res_id)] = ss
    except Exception:
        pass
    
    for atom in atoms:
        key = (atom['chain'], atom['residue_id'])
        if key in ss_map:
            atom['ss'] = ss_map[key]
    
    ss_regions = []
    current_ss = None
    current_chain = None
    start_res = None
    end_res = None
    
    sorted_atoms = sorted(atoms, key=lambda a: (a['chain'], a['residue_id']))
    prev_res = None
    
    for atom in sorted_atoms:
        res_key = (atom['chain'], atom['residue_id'])
        if res_key == prev_res:
            continue
        prev_res = res_key
        
        if current_ss is None:
            current_ss = atom['ss']
            current_chain = atom['chain']
            start_res = atom['residue_id']
            end_res = atom['residue_id']
        elif atom['ss'] == current_ss and atom['chain'] == current_chain:
            end_res = atom['residue_id']
        else:
            if current_ss in ('helix', 'sheet'):
                ss_regions.append({
                    'type': current_ss,
                    'chain': current_chain,
                    'start': start_res,
                    'end': end_res
                })
            current_ss = atom['ss']
            current_chain = atom['chain']
            start_res = atom['residue_id']
            end_res = atom['residue_id']
    
    if current_ss in ('helix', 'sheet'):
        ss_regions.append({
            'type': current_ss,
            'chain': current_chain,
            'start': start_res,
            'end': end_res
        })
    
    return ss_regions

def parse_pdb(pdb_id):
    pdb_id = pdb_id.strip()
    
    if not pdb_id:
        raise InvalidPDBError('PDB ID 不能为空')
    
    if not re.match(r'^[A-Za-z0-9]{1,4}$', pdb_id):
        raise InvalidPDBError('PDB ID 格式不正确，应为 1-4 位字母或数字')
    
    cached = get_cached_data(pdb_id)
    if cached:
        return cached
    
    filepath, suffix = download_pdb(pdb_id)
    if not filepath:
        raise InvalidPDBError(f'未找到 PDB ID "{pdb_id.upper()}"，请检查输入是否正确')
    
    try:
        if suffix == '.pdb':
            parser = PDBParser(QUIET=True)
        else:
            parser = MMCIFParser(QUIET=True)
        
        structure = parser.get_structure(pdb_id, filepath)
        atoms, bonds = calculate_bonds(structure)
        ss_regions = parse_secondary_structure(structure, atoms)
        
        result = {
            'pdb_id': pdb_id.upper(),
            'atoms': atoms,
            'bonds': bonds,
            'secondary_structure': ss_regions,
            'element_colors': ELEMENT_COLORS
        }
        
        set_cached_data(pdb_id, result)
        return result
    except (PDBIOException, PDBConstructionException) as e:
        raise InvalidPDBError(f'PDB 文件解析失败: {str(e)}')
    finally:
        if filepath and os.path.exists(filepath):
            os.unlink(filepath)

@app.route('/api/pdb/<pdb_id>')
def get_pdb(pdb_id):
    try:
        data = parse_pdb(pdb_id.strip())
        return jsonify(data)
    except InvalidPDBError as e:
        return jsonify({'error': str(e)}), 400
    except Exception as e:
        return jsonify({'error': f'服务器内部错误: {str(e)}'}), 500

@app.route('/api/pdb/<pdb_id>/info')
def get_pdb_info_route(pdb_id):
    try:
        data = get_pdb_info(pdb_id.strip())
        return jsonify(data)
    except InvalidPDBError as e:
        return jsonify({'error': str(e)}), 400
    except Exception as e:
        return jsonify({'error': f'服务器内部错误: {str(e)}'}), 500

@app.route('/api/cache/clear/<pdb_id>')
def clear_cache(pdb_id):
    if USE_REDIS:
        key = get_cache_key(pdb_id)
        redis_client.delete(key)
        return jsonify({'status': 'cleared'})
    return jsonify({'status': 'no cache'})

@app.route('/')
def index():
    return send_from_directory('static', 'index.html')

if __name__ == '__main__':
    os.makedirs('static', exist_ok=True)
    app.run(host='0.0.0.0', port=5000, debug=True)
