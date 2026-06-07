# 3D 分子查看器

一个基于 Flask + Biopython + Babylon.js 的 3D 分子可视化 Web 应用。

## 功能特性

- **PDB 文件加载**：输入 PDB ID 即可从 RCSB PDB 数据库下载并解析蛋白质结构
- **3D 可视化**：使用 Babylon.js 渲染原子（球体）和化学键（圆柱）
- **交互操作**：鼠标拖拽旋转、滚轮缩放、右键平移
- **原子信息**：点击/悬停原子显示元素符号、残基、坐标、二级结构等信息
- **着色模式切换**：
  - 按元素着色（CPK 配色方案）
  - 按二级结构着色（α-螺旋、β-折叠、无规卷曲）
  - 按残基类型着色（20 种标准氨基酸）
- **二级结构解析**：使用 DSSP 算法识别 α-螺旋和 β-折叠
- **Redis 缓存**：已解析的 PDB 数据自动缓存，避免重复下载和解析

## 项目结构

```
wa73/
├── app.py                 # Flask 后端主程序
├── requirements.txt       # Python 依赖
├── README.md              # 项目说明
└── static/
    ├── index.html         # 前端 HTML 页面
    └── app.js             # 前端 Babylon.js 渲染逻辑
```

## 环境要求

- Python 3.8+
- Redis（可选，用于数据缓存）

## 安装与运行

### 1. 安装 Python 依赖

```bash
pip install -r requirements.txt
```

### 2. 启动 Redis（可选）

如果需要缓存功能，请先启动 Redis 服务：

```bash
# Windows（如果已安装）
redis-server

# 或者使用 Docker
docker run -d -p 6379:6379 redis
```

> 如果 Redis 不可用，程序会自动降级为无缓存模式，不影响正常使用。

### 3. 启动 Flask 应用

```bash
python app.py
```

### 4. 访问应用

在浏览器中打开：`http://localhost:5000`

## 使用说明

1. 在输入框中输入 PDB ID（例如 `1CRN`、`4HHB`、`1ABC`）
2. 点击"加载分子"按钮或按回车键
3. 使用鼠标与分子交互：
   - **左键拖拽**：旋转视角
   - **滚轮**：缩放
   - **右键拖拽**：平移
   - **悬停/点击原子**：查看原子详细信息
4. 在左侧面板切换着色模式

## API 接口

### 获取 PDB 数据

```
GET /api/pdb/<pdb_id>
```

返回 JSON 格式的分子数据，包含：
- `pdb_id`: PDB 编号
- `atoms`: 原子列表（id、元素、坐标、残基、二级结构等）
- `bonds`: 化学键列表
- `secondary_structure`: 二级结构区域
- `element_colors`: 元素配色

### 清除缓存

```
GET /api/cache/clear/<pdb_id>
```

## 技术栈

**后端**：
- Flask - Web 框架
- Biopython - PDB 解析和 DSSP 二级结构计算
- Redis - 数据缓存
- requests - PDB 文件下载

**前端**：
- Babylon.js - 3D 渲染引擎
- 原生 JavaScript - 交互逻辑
