// src/models.js
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLB_LIMITS } from './schema.js';

function makeUniqueModelId(filename, existingIds = new Set()) {
  const stem = String(filename || 'model')
    .replace(/\.[^/.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 26) || 'mdl';
  let id = `mdl_${stem}`;
  let n = 2;
  while (existingIds.has(id)) id = `mdl_${stem.slice(0, 22)}_${n++}`;
  return id;
}

function inspectGLBBinaryHeader(arrayBuffer) {
  if (arrayBuffer.byteLength < 20) throw new Error('File too small to be a valid GLB.');
  const view = new DataView(arrayBuffer);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  if (magic !== 0x46546c67 || version !== 2) throw new Error('Invalid glTF 2.0 binary (.glb) header.');

  const chunk0Len = view.getUint32(12, true);
  const chunk0Type = view.getUint32(16, true);
  if (chunk0Type !== 0x4e4f534a || 20 + chunk0Len > arrayBuffer.byteLength) {
    throw new Error('Corrupt glTF JSON chunk.');
  }

  const jsonBytes = new Uint8Array(arrayBuffer, 20, chunk0Len);
  const gltfJson = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes));

  const reqExts = gltfJson.extensionsRequired || [];
  if (reqExts.includes('KHR_draco_mesh_compression') || reqExts.includes('EXT_meshopt_compression')) {
    throw new Error('Compressed GLB (Draco/Meshopt) is unsupported on lightweight mobile mode. Export standard uncompressed .glb.');
  }

  const nodes = (gltfJson.nodes || []).length;
  const materials = (gltfJson.materials || []).length;
  const images = (gltfJson.images || []).length;

  if (nodes < 1 || nodes > GLB_LIMITS.maxNodes) throw new Error(`Node count (${nodes}) exceeds limit (1..${GLB_LIMITS.maxNodes}).`);
  if (materials > GLB_LIMITS.maxMaterials) throw new Error(`Material count (${materials}) exceeds limit (${GLB_LIMITS.maxMaterials}).`);
  if (images > GLB_LIMITS.maxImages) throw new Error(`Embedded image count (${images}) exceeds limit (${GLB_LIMITS.maxImages}).`);

  const bufferViews = gltfJson.bufferViews || [];
  (gltfJson.images || []).forEach((img, i) => {
    if (img.bufferView !== undefined) {
      const bv = bufferViews[img.bufferView];
      if (bv && bv.byteLength > 1.5 * 1024 * 1024) {
        throw new Error(`Embedded image #${i + 1} is ${(bv.byteLength / (1024 * 1024)).toFixed(1)} MB (max 1.5 MB each).`);
      }
    }
  });

  return { nodes, materials, images };
}

function disposeObject3DDeep(root) {
  if (!root) return;
  const seenTex = new Set();
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach((m) => {
        for (const val of Object.values(m)) {
          if (val && val.isTexture && !seenTex.has(val)) {
            seenTex.add(val);
            val.dispose();
          }
        }
        m.dispose();
      });
    }
  });
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64DataUrlToArrayBuffer(dataUrl) {
  const idx = dataUrl.indexOf(',');
  const b64 = idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export async function importGLBFileSafely(file, { existingIds = new Set() } = {}) {
  if (!file) throw new Error('No GLB file selected.');
  if (!/\.glb$/i.test(file.name || '') && file.type !== 'model/gltf-binary') {
    throw new Error('Please select a binary .glb file.');
  }
  if (file.size > GLB_LIMITS.maxFileBytes) {
    throw new Error(`GLB too large (${(file.size / (1024 * 1024)).toFixed(2)} MB). Max is 3.0 MB.`);
  }

  const buffer = await file.arrayBuffer();
  const headerInfo = inspectGLBBinaryHeader(buffer);

  const loader = new GLTFLoader();
  let parsedRoot = null;
  try {
    const gltf = await new Promise((resolve, reject) => {
      loader.parse(buffer, '', resolve, reject);
    });
    parsedRoot = gltf.scene || gltf.scenes?.[0];
    if (!parsedRoot) throw new Error('GLB contains no scene.');

    let triangles = 0;
    const seenTex = new Set();
    parsedRoot.traverse((node) => {
      if (node.isMesh && node.geometry) {
        const g = node.geometry;
        if (g.index) triangles += Math.floor(g.index.count / 3);
        else if (g.attributes?.position) triangles += Math.floor(g.attributes.position.count / 3);
      }
      if (node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        mats.forEach((m) => {
          for (const val of Object.values(m)) {
            if (val && val.isTexture && !seenTex.has(val)) {
              seenTex.add(val);
              const w = val.image?.width || 0;
              const h = val.image?.height || 0;
              if (w > GLB_LIMITS.maxImageDim || h > GLB_LIMITS.maxImageDim) {
                throw new Error(`Embedded texture (${w}x${h}) exceeds ${GLB_LIMITS.maxImageDim}px limit for 4 GB RAM.`);
              }
            }
          }
        });
      }
    });

    if (triangles < 1) throw new Error('GLB contains 0 triangles.');
    if (triangles > GLB_LIMITS.maxTriangles) {
      throw new Error(`Model has ${triangles.toLocaleString()} triangles (max ${GLB_LIMITS.maxTriangles.toLocaleString()}).`);
    }

    const box = new THREE.Box3().setFromObject(parsedRoot);
    const size = new THREE.Vector3();
    box.getSize(size);

    const id = makeUniqueModelId(file.name, existingIds);
    const cleanName = (file.name || id).replace(/\.[^/.]+$/, '').slice(0, 40) || id;
    const dataUrl = `data:model/gltf-binary;base64,${arrayBufferToBase64(buffer)}`;

    return {
      id,
      name: cleanName,
      triangles,
      nodes: headerInfo.nodes,
      materials: headerInfo.materials,
      images: seenTex.size,
      bounds: [Number(size.x.toFixed(3)), Number(size.y.toFixed(3)), Number(size.z.toFixed(3))],
      dataUrl,
      createdAt: new Date().toISOString()
    };
  } finally {
    disposeObject3DDeep(parsedRoot);
  }
}

export class RetroModelLibrary {
  constructor() {
    this._cache = new Map();
    this._loader = new GLTFLoader();
  }

  syncModels(modelsMap = {}, onModelReady = null) {
    const nextIds = new Set(Object.keys(modelsMap || {}));
    for (const id of [...this._cache.keys()]) {
      if (!nextIds.has(id)) this.removeModel(id);
    }
    for (const [id, asset] of Object.entries(modelsMap || {})) {
      const prev = this._cache.get(id);
      if (prev && prev.dataUrl === asset.dataUrl) continue;
      if (prev) this.removeModel(id);

      const entry = { id, dataUrl: asset.dataUrl, template: null, ready: false };
      this._cache.set(id, entry);

      try {
        const buf = base64DataUrlToArrayBuffer(asset.dataUrl);
        this._loader.parse(buf, '', (gltf) => {
          const cur = this._cache.get(id);
          if (!cur || cur.dataUrl !== asset.dataUrl) {
            disposeObject3DDeep(gltf.scene);
            return;
          }
          const root = gltf.scene || new THREE.Group();
          // Ground model cleanly at y=0 and center X/Z around local origin
          const box = new THREE.Box3().setFromObject(root);
          const center = new THREE.Vector3();
          box.getCenter(center);
          root.position.set(-center.x, -box.min.y, -center.z);

          // Apply NearestFilter to embedded textures and flatten heavy PBR maps for PS1 harmony
          root.traverse((obj) => {
            if (obj.isMesh && obj.material) {
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
              mats.forEach((m) => {
                if (m.map) {
                  m.map.magFilter = THREE.NearestFilter;
                  m.map.minFilter = THREE.NearestFilter;
                  m.map.generateMipmaps = false;
                  m.map.needsUpdate = true;
                }
                if ('roughness' in m) m.roughness = Math.max(0.75, m.roughness);
                if ('metalness' in m) m.metalness = Math.min(0.15, m.metalness);
              });
            }
          });

          const wrapper = new THREE.Group();
          wrapper.add(root);
          cur.template = wrapper;
          cur.ready = true;
          onModelReady?.(id);
        }, () => { /* Safe fallback if parse fails */ });
      } catch {
        // Safe fallback
      }
    }
  }

  instantiateModel(id) {
    const entry = this._cache.get(id);
    if (!entry || !entry.ready || !entry.template) return null;
    return entry.template.clone(true);
  }

  removeModel(id) {
    const entry = this._cache.get(id);
    if (entry?.template) disposeObject3DDeep(entry.template);
    this._cache.delete(id);
  }

  disposeAll() {
    for (const id of [...this._cache.keys()]) this.removeModel(id);
  }
}