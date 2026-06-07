const canvas = document.getElementById('renderCanvas');
const engine = new BABYLON.Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true });

let scene, camera, light, ambientLight;
let atomMeshes = [];
let bondMeshes = [];
let currentData = null;
let currentColorMode = 'element';
let atomMap = {};

let measureMode = false;
let selectedAtoms = [];
let measureLine = null;
let measureLabel = null;
let highlightMeshes = [];

const SS_COLORS = {
    helix: '#FF6B6B',
    sheet: '#4ECDC4',
    coil: '#95A5A6'
};

const RESIDUE_COLORS = {
    ALA: '#8CFF8C', ARG: '#00007C', ASN: '#FF7C70', ASP: '#A00042',
    CYS: '#FFFF70', GLN: '#FF4C4C', GLU: '#660000', GLY: '#FFFFFF',
    HIS: '#7070FF', ILE: '#004C00', LEU: '#455E45', LYS: '#4747B8',
    MET: '#B8A042', PHE: '#534C52', PRO: '#525252', SER: '#FF7042',
    THR: '#B84C00', TRP: '#4F4600', TYR: '#8C704C', VAL: '#FF8C00'
};

const ELEMENT_RADII = {
    H: 0.25, C: 0.40, N: 0.38, O: 0.36, F: 0.32, P: 0.46, S: 0.44,
    CL: 0.40, BR: 0.43, I: 0.46, FE: 0.48, CA: 0.50, NA: 0.45,
    K: 0.48, MG: 0.45, ZN: 0.42, CU: 0.40, MN: 0.44, NI: 0.42, CO: 0.42
};

function initScene() {
    scene = new BABYLON.Scene(engine);
    scene.clearColor = new BABYLON.Color4(0.1, 0.1, 0.18, 1);

    camera = new BABYLON.ArcRotateCamera(
        'camera', -Math.PI / 2, Math.PI / 2.5, 20,
        BABYLON.Vector3.Zero(), scene
    );
    camera.attachControl(canvas, true);
    camera.lowerRadiusLimit = 5;
    camera.upperRadiusLimit = 200;
    camera.wheelPrecision = 20;
    camera.panningSensibility = 50;

    light = new BABYLON.DirectionalLight('light', new BABYLON.Vector3(-1, -1, -0.5), scene);
    light.intensity = 0.8;

    ambientLight = new BABYLON.HemisphericLight('ambient', new BABYLON.Vector3(0, 1, 0), scene);
    ambientLight.intensity = 0.4;
    ambientLight.diffuse = new BABYLON.Color3(0.6, 0.6, 0.7);
    ambientLight.groundColor = new BABYLON.Color3(0.2, 0.2, 0.2);

    engine.runRenderLoop(() => {
        scene.render();
    });

    window.addEventListener('resize', () => {
        engine.resize();
    });

    setupPicking();
}

function hexToColor3(hex) {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    return new BABYLON.Color3(r, g, b);
}

function getElementColor(element) {
    const colors = currentData.element_colors || {};
    return hexToColor3(colors[element] || '#909090');
}

function getSSColor(ss) {
    return hexToColor3(SS_COLORS[ss] || SS_COLORS.coil);
}

function getResidueColor(residue) {
    return hexToColor3(RESIDUE_COLORS[residue] || '#888888');
}

function getAtomColor(atom) {
    switch (currentColorMode) {
        case 'element': return getElementColor(atom.element);
        case 'ss': return getSSColor(atom.ss);
        case 'residue': return getResidueColor(atom.residue);
        default: return getElementColor(atom.element);
    }
}

function clearMolecule() {
    atomMeshes.forEach(m => m.dispose());
    bondMeshes.forEach(m => m.dispose());
    atomMeshes = [];
    bondMeshes = [];
    atomMap = {};
    clearMeasurement();
}

function clearMeasurement() {
    if (measureLine) {
        measureLine.dispose();
        measureLine = null;
    }
    if (measureLabel) {
        measureLabel.dispose();
        measureLabel = null;
    }
    highlightMeshes.forEach(m => m.dispose());
    highlightMeshes = [];
    selectedAtoms = [];
    updateMeasureUI();
}

function createHighlightMesh(atomMesh, color) {
    const highlight = BABYLON.MeshBuilder.CreateSphere('highlight', {
        diameter: atomMesh.getBoundingInfo().boundingSphere.radius * 2.8,
        segments: 16
    }, scene);
    highlight.position = atomMesh.position.clone();
    const mat = new BABYLON.StandardMaterial('highlightMat', scene);
    mat.emissiveColor = hexToColor3(color);
    mat.diffuseColor = hexToColor3(color);
    mat.alpha = 0.4;
    highlight.material = mat;
    return highlight;
}

function createDashedLine(from, to, color) {
    const points = [];
    const segments = 30;
    for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        points.push(new BABYLON.Vector3(
            from.x + (to.x - from.x) * t,
            from.y + (to.y - from.y) * t,
            from.z + (to.z - from.z) * t
        ));
    }
    
    const dashSize = 0.15;
    const gapSize = 0.1;
    const lines = BABYLON.MeshBuilder.CreateLineSystem('dashedLine', {
        lines: [points],
        useVertexAlpha: false
    }, scene);
    
    lines.color = hexToColor3(color);
    lines.lineWidth = 3;
    return lines;
}

function createDistanceLabel(position, distance) {
    const plane = BABYLON.MeshBuilder.CreatePlane('label', { width: 1.4, height: 0.5 }, scene);
    plane.position = position.clone();
    plane.position.y += 0.3;
    
    const textureSize = 512;
    const texture = new BABYLON.DynamicTexture('distanceTex', textureSize, scene, false);
    texture.hasAlpha = true;
    
    const ctx = texture.getContext();
    ctx.clearRect(0, 0, textureSize, textureSize);
    
    const text = distance.toFixed(2) + ' Å';
    ctx.font = 'bold 48px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    
    ctx.strokeStyle = '#e94560';
    ctx.lineWidth = 6;
    ctx.strokeText(text, textureSize / 2, textureSize / 2);
    
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, textureSize / 2, textureSize / 2);
    
    texture.update();
    
    const mat = new BABYLON.StandardMaterial('labelMat', scene);
    mat.diffuseTexture = texture;
    mat.opacityTexture = texture;
    mat.emissiveColor = new BABYLON.Color3(1, 1, 1);
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    plane.material = mat;
    
    plane.billboardMode = BABYLON.Mesh.BILLBOARDMODE_ALL;
    return plane;
}

function calculateDistance(atom1, atom2) {
    const dx = atom1.coord[0] - atom2.coord[0];
    const dy = atom1.coord[1] - atom2.coord[1];
    const dz = atom1.coord[2] - atom2.coord[2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function toggleMeasureMode() {
    measureMode = !measureMode;
    const btn = document.getElementById('measureBtn');
    const info = document.getElementById('measureInfo');
    
    if (measureMode) {
        btn.classList.add('active');
        btn.textContent = '📍 关闭测距模式';
        info.style.display = 'block';
        clearMeasurement();
    } else {
        btn.classList.remove('active');
        btn.textContent = '📍 开启测距模式';
        info.style.display = 'none';
        clearMeasurement();
    }
}

function updateMeasureUI() {
    document.getElementById('measureCount').textContent = selectedAtoms.length;
    const resultDiv = document.getElementById('measureResult');
    if (selectedAtoms.length === 2) {
        const dist = calculateDistance(selectedAtoms[0].atomData, selectedAtoms[1].atomData);
        document.getElementById('distanceValue').textContent = dist.toFixed(2);
        resultDiv.style.display = 'block';
    } else {
        resultDiv.style.display = 'none';
    }
}

function handleAtomClickForMeasure(mesh) {
    if (!measureMode) return;
    
    const index = selectedAtoms.findIndex(m => m === mesh);
    if (index !== -1) {
        highlightMeshes[index].dispose();
        highlightMeshes.splice(index, 1);
        selectedAtoms.splice(index, 1);
        updateMeasureUI();
        refreshMeasureVisuals();
        return;
    }
    
    if (selectedAtoms.length >= 2) {
        clearMeasurement();
    }
    
    selectedAtoms.push(mesh);
    const highlight = createHighlightMesh(mesh, '#e94560');
    highlightMeshes.push(highlight);
    updateMeasureUI();
    
    if (selectedAtoms.length === 2) {
        refreshMeasureVisuals();
    }
}

function refreshMeasureVisuals() {
    if (measureLine) {
        measureLine.dispose();
        measureLine = null;
    }
    if (measureLabel) {
        measureLabel.dispose();
        measureLabel = null;
    }
    
    if (selectedAtoms.length === 2) {
        const from = selectedAtoms[0].position;
        const to = selectedAtoms[1].position;
        measureLine = createDashedLine(from, to, '#e94560');
        
        const mid = from.add(to).scale(0.5);
        const dist = calculateDistance(selectedAtoms[0].atomData, selectedAtoms[1].atomData);
        measureLabel = createDistanceLabel(mid, dist);
    }
}

function createAtomMesh(atom, index) {
    const radius = ELEMENT_RADII[atom.element] || 0.35;
    const sphere = BABYLON.MeshBuilder.CreateSphere(`atom_${index}`, {
        diameter: radius * 2,
        segments: 16
    }, scene);

    sphere.position = new BABYLON.Vector3(
        atom.coord[0] * 0.3,
        atom.coord[1] * 0.3,
        atom.coord[2] * 0.3
    );

    const mat = new BABYLON.StandardMaterial(`mat_atom_${index}`, scene);
    mat.diffuseColor = getAtomColor(atom);
    mat.specularColor = new BABYLON.Color3(0.3, 0.3, 0.3);
    mat.specularPower = 32;
    sphere.material = mat;

    sphere.atomData = atom;
    atomMap[atom.id] = sphere;
    atomMeshes.push(sphere);
    return sphere;
}

function createBondMesh(bond) {
    const fromMesh = atomMap[bond.from];
    const toMesh = atomMap[bond.to];
    if (!fromMesh || !toMesh) return null;

    const from = fromMesh.position;
    const to = toMesh.position;
    const dir = to.subtract(from);
    const length = dir.length();
    if (length < 0.1) return null;

    const cylinder = BABYLON.MeshBuilder.CreateCylinder(`bond_${bond.from}_${bond.to}`, {
        height: length,
        diameter: 0.12,
        tessellation: 8
    }, scene);

    cylinder.position = from.add(to).scale(0.5);
    cylinder.lookAt(to);
    cylinder.rotate(BABYLON.Axis.X, Math.PI / 2, BABYLON.Space.LOCAL);

    const mat = new BABYLON.StandardMaterial(`mat_bond_${bond.from}_${bond.to}`, scene);
    mat.diffuseColor = new BABYLON.Color3(0.5, 0.5, 0.5);
    mat.specularColor = new BABYLON.Color3(0.2, 0.2, 0.2);
    cylinder.material = mat;

    bondMeshes.push(cylinder);
    return cylinder;
}

function renderMolecule(data) {
    clearMolecule();
    currentData = data;

    data.atoms.forEach((atom, index) => {
        createAtomMesh(atom, index);
    });

    data.bonds.forEach(bond => {
        createBondMesh(bond);
    });

    if (atomMeshes.length > 0) {
        let minX = Infinity, maxX = -Infinity;
        let minY = Infinity, maxY = -Infinity;
        let minZ = Infinity, maxZ = -Infinity;

        atomMeshes.forEach(m => {
            minX = Math.min(minX, m.position.x);
            maxX = Math.max(maxX, m.position.x);
            minY = Math.min(minY, m.position.y);
            maxY = Math.max(maxY, m.position.y);
            minZ = Math.min(minZ, m.position.z);
            maxZ = Math.max(maxZ, m.position.z);
        });

        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;
        const centerZ = (minZ + maxZ) / 2;
        const size = Math.max(maxX - minX, maxY - minY, maxZ - minZ);

        camera.target = new BABYLON.Vector3(centerX, centerY, centerZ);
        camera.radius = size * 1.5;
    }

    updateInfoPanel(data);
}

function updateInfoPanel(data) {
    document.getElementById('infoPdb').textContent = data.pdb_id;
    document.getElementById('infoAtoms').textContent = data.atoms.length;
    document.getElementById('infoBonds').textContent = data.bonds.length;

    const helixCount = data.secondary_structure.filter(s => s.type === 'helix').length;
    const sheetCount = data.secondary_structure.filter(s => s.type === 'sheet').length;
    document.getElementById('infoHelix').textContent = helixCount;
    document.getElementById('infoSheet').textContent = sheetCount;
}

function updateColors() {
    if (!currentData) return;
    atomMeshes.forEach((mesh, index) => {
        const atom = currentData.atoms[index];
        mesh.material.diffuseColor = getAtomColor(atom);
        mesh.material.markAsDirty();
    });
}

function setColorMode(mode) {
    currentColorMode = mode;
    document.querySelectorAll('.color-mode-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    updateColors();
}

function setupPicking() {
    const tooltip = document.getElementById('atomTooltip');
    let hoverMesh = null;

    scene.onPointerObservable.add((pointerInfo) => {
        switch (pointerInfo.type) {
            case BABYLON.PointerEventTypes.POINTERMOVE: {
                const pick = scene.pick(scene.pointerX, scene.pointerY);
                if (pick && pick.hit && pick.pickedMesh && pick.pickedMesh.atomData) {
                    const atom = pick.pickedMesh.atomData;
                    tooltip.style.display = 'block';
                    tooltip.style.left = (pointerInfo.event.clientX + 15) + 'px';
                    tooltip.style.top = (pointerInfo.event.clientY + 15) + 'px';
                    tooltip.innerHTML = `
                        <div class="tt-title">${atom.element} - ${atom.name}</div>
                        <div class="tt-row"><span class="tt-label">残基:</span><span>${atom.residue} ${atom.residue_id}</span></div>
                        <div class="tt-row"><span class="tt-label">链:</span><span>${atom.chain}</span></div>
                        <div class="tt-row"><span class="tt-label">坐标:</span><span>(${atom.coord[0].toFixed(2)}, ${atom.coord[1].toFixed(2)}, ${atom.coord[2].toFixed(2)})</span></div>
                        <div class="tt-row"><span class="tt-label">二级结构:</span><span>${atom.ss}</span></div>
                    `;
                    hoverMesh = pick.pickedMesh;
                    canvas.style.cursor = 'pointer';
                } else {
                    tooltip.style.display = 'none';
                    hoverMesh = null;
                    canvas.style.cursor = 'default';
                }
                break;
            }
            case BABYLON.PointerEventTypes.POINTERPICK: {
                const pick = scene.pick(scene.pointerX, scene.pointerY);
                if (pick && pick.hit && pick.pickedMesh && pick.pickedMesh.atomData) {
                    const mesh = pick.pickedMesh;
                    if (measureMode) {
                        handleAtomClickForMeasure(mesh);
                    } else {
                        console.log('Clicked atom:', mesh.atomData);
                    }
                } else if (measureMode && pick && !pick.hit) {
                }
                break;
            }
        }
    });
}

async function loadPdbInfo(pdbId) {
    try {
        const response = await fetch(`/api/pdb/${encodeURIComponent(pdbId.trim())}/info`);
        if (response.ok) {
            const data = await response.json();
            updateDetailInfoPanel(data);
        }
    } catch (err) {
        console.warn('Could not load PDB info:', err);
    }
}

function updateDetailInfoPanel(info) {
    const setText = (id, value, suffix = '') => {
        const el = document.getElementById(id);
        if (el) {
            el.textContent = value ? value + suffix : '-';
        }
    };
    
    setText('infoTitle', info.title);
    setText('infoMethod', info.experiment_method);
    setText('infoResolution', info.resolution, ' Å');
    setText('infoWeight', info.molecular_weight, ' Da');
    setText('infoChains', info.num_chains);
    setText('infoResidues', info.num_residues);
    setText('infoDate', info.deposition_date);
}

function showError(title, message) {
    const modal = document.getElementById('errorModal');
    document.getElementById('errorTitle').textContent = title;
    document.getElementById('errorMessage').textContent = message;
    modal.classList.add('show');
}

function hideError() {
    document.getElementById('errorModal').classList.remove('show');
}

async function loadPdb(pdbId) {
    const trimmedId = pdbId.trim();
    if (!trimmedId) {
        showError('输入错误', '请输入有效的 PDB ID');
        return;
    }

    const loadBtn = document.getElementById('loadBtn');
    const statusEl = document.getElementById('status');
    
    loadBtn.disabled = true;
    statusEl.classList.remove('error');
    setStatus('<span class="loading"></span>正在加载...', true);

    try {
        const response = await fetch(`/api/pdb/${encodeURIComponent(trimmedId)}`);
        const data = await response.json();

        if (!response.ok || data.error) {
            const errorMsg = data.error || `请求失败 (HTTP ${response.status})`;
            statusEl.classList.add('error');
            setStatus('加载失败');
            
            if (response.status === 400) {
                showError('无效的 PDB ID', errorMsg);
            } else if (response.status === 500) {
                showError('服务器错误', errorMsg);
            } else {
                showError('加载失败', errorMsg);
            }
        } else {
            renderMolecule(data);
            loadPdbInfo(trimmedId);
            statusEl.classList.remove('error');
            setStatus(`已加载 ${data.pdb_id} (${data.atoms.length} 个原子, ${data.bonds.length} 个键)`);
        }
    } catch (err) {
        statusEl.classList.add('error');
        setStatus('网络错误');
        showError('网络错误', '无法连接到服务器，请检查后端服务是否已启动。\n\n详细信息: ' + err.message);
    } finally {
        loadBtn.disabled = false;
    }
}

function setStatus(text, isHtml = false) {
    const el = document.getElementById('status');
    if (isHtml) {
        el.innerHTML = text;
    } else {
        el.textContent = text;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    initScene();

    document.getElementById('loadBtn').addEventListener('click', () => {
        const pdbId = document.getElementById('pdbInput').value;
        loadPdb(pdbId);
    });

    document.getElementById('pdbInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            loadPdb(e.target.value);
        }
    });

    document.querySelectorAll('.color-mode-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            setColorMode(btn.dataset.mode);
        });
    });

    document.getElementById('measureBtn').addEventListener('click', toggleMeasureMode);
    document.getElementById('clearMeasureBtn').addEventListener('click', clearMeasurement);

    document.getElementById('errorClose').addEventListener('click', hideError);
    document.getElementById('errorModal').addEventListener('click', (e) => {
        if (e.target.id === 'errorModal') {
            hideError();
        }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            hideError();
        }
    });

    setTimeout(() => {
        loadPdb('1CRN');
    }, 500);
});
