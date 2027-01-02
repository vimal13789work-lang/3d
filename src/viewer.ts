import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type { MeshData } from './types';

export class ModelViewer {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private currentMesh: THREE.Mesh | null = null;
  private animationFrameId: number | null = null;
  private material: THREE.MeshStandardMaterial;
  private grid: THREE.GridHelper;

  constructor(container: HTMLElement) {
    this.container = container;

    const width = container.clientWidth || 600;
    const height = container.clientHeight || 600;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x090d16);

    this.camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
    this.camera.position.set(0, 0.5, 2.2);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.05;
    this.controls.target.set(0, 0, 0);

    // Lighting: Hemisphere + Key & Fill Directional Lights
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0x8888aa, 1.8);
    hemiLight.position.set(0, 20, 0);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.6);
    keyLight.position.set(3, 5, 4);
    keyLight.castShadow = true;
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x88bbff, 0.6);
    fillLight.position.set(-3, 2, -3);
    this.scene.add(fillLight);

    // Subtle ground grid
    this.grid = new THREE.GridHelper(4, 20, 0x3b82f6, 0x1e293b);
    this.grid.position.y = -0.5;
    this.scene.add(this.grid);

    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.6,
      metalness: 0,
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!this.container) return;
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      if (w > 0 && h > 0) {
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    this.animate();
  }

  public setMesh(data: MeshData): void {
    if (this.currentMesh) {
      this.scene.remove(this.currentMesh);
      this.currentMesh.geometry.dispose();
      this.currentMesh = null;
    }

    const { texture } = data;
    const canvas = document.createElement('canvas');
    canvas.width = texture.width;
    canvas.height = texture.height;
    canvas.getContext('2d')!.putImageData(new ImageData(texture.data, texture.width, texture.height), 0, 0);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.flipY = false;
    map.generateMipmaps = false; // tiles would bleed into each other
    map.minFilter = THREE.LinearFilter;
    this.material.map?.dispose();
    this.material.map = map;
    this.material.needsUpdate = true;

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geometry.computeBoundingBox();
    this.grid.position.y = geometry.boundingBox!.min.y;

    this.currentMesh = new THREE.Mesh(geometry, this.material);
    this.scene.add(this.currentMesh);

    geometry.computeBoundingSphere();
    const sphere = geometry.boundingSphere;
    if (sphere) {
      this.controls.target.copy(sphere.center);
      this.camera.position.set(sphere.center.x, sphere.center.y + 0.2, sphere.radius * 3.5);
      this.controls.update();
    }
  }

  public resetCamera(): void {
    if (this.currentMesh) {
      this.currentMesh.geometry.computeBoundingSphere();
      const sphere = this.currentMesh.geometry.boundingSphere;
      if (sphere) {
        this.controls.target.copy(sphere.center);
        this.camera.position.set(sphere.center.x, sphere.center.y + 0.2, sphere.radius * 3.5);
        this.controls.update();
      }
    } else {
      this.camera.position.set(0, 0.5, 2.2);
      this.controls.target.set(0, 0, 0);
      this.controls.update();
    }
  }

  public toggleWireframe(enabled: boolean): void {
    this.material.wireframe = enabled;
  }

  public toggleAutoRotate(enabled: boolean): void {
    this.controls.autoRotate = enabled;
    this.controls.autoRotateSpeed = 2.0;
  }

  public getStats(): { vertexCount: number; triangleCount: number } {
    if (!this.currentMesh || !this.currentMesh.geometry) {
      return { vertexCount: 0, triangleCount: 0 };
    }
    const geom = this.currentMesh.geometry;
    const posAttr = geom.getAttribute('position');
    const vertexCount = posAttr ? posAttr.count : 0;
    const indexAttr = geom.getIndex();
    const triangleCount = indexAttr ? indexAttr.count / 3 : vertexCount / 3;
    return { vertexCount, triangleCount: Math.round(triangleCount) };
  }

  public async exportGLB(): Promise<void> {
    if (!this.currentMesh) {
      throw new Error('No 3D model loaded to export.');
    }

    const exporter = new GLTFExporter();
    return new Promise((resolve, reject) => {
      exporter.parse(
        this.currentMesh!,
        (gltf) => {
          try {
            let blob: Blob;
            if (gltf instanceof ArrayBuffer) {
              blob = new Blob([gltf], { type: 'model/gltf-binary' });
            } else {
              const output = JSON.stringify(gltf);
              blob = new Blob([output], { type: 'model/gltf-binary' });
            }

            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'cartoon-character.glb';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            resolve();
          } catch (err) {
            reject(err);
          }
        },
        (error) => reject(error),
        { binary: true }
      );
    });
  }

  private animate = (): void => {
    this.animationFrameId = requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  public dispose(): void {
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
    }
    this.renderer.dispose();
    this.container.innerHTML = '';
  }
}
