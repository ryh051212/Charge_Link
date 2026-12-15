import {
  BoxGeometry, DataTexture, LinearFilter, LinearMipMapLinearFilter, Mesh, MeshStandardMaterial,
  RepeatWrapping, Scene, SRGBColorSpace,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

// 纹理只描述石材颗粒与板缝，纹理坐标按墙面米数重复，转动相机时不漂移。
function limestoneTexture() {
  const size = 256
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const vein = Math.sin(y * 0.32 + Math.sin(x * 0.049) * 2.8)
      const grain = Math.sin(x * 127 + y * 371) * 43758.5453
      let shade = 232 + 5 * vein + 15 * (grain - Math.floor(grain))
      if (x % 64 < 2 || y % 128 < 3) shade *= 0.69
      pixels.set([shade, shade - 2, shade - 5, 255], i)
    }
  }
  const texture = new DataTexture(pixels, size, size)
  texture.colorSpace = SRGBColorSpace
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.magFilter = LinearFilter
  texture.minFilter = LinearMipMapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

function stoneCourse(width, depth, thickness, offset) {
  const geometry = new BoxGeometry(width, depth, thickness)
  const { position, normal, uv } = geometry.attributes
  for (let i = 0; i < position.count; i++) {
    const top = position.getZ(i) > 0
    const x = position.getX(i)
    const y = position.getY(i)
    // 与上一层交接处留下窄小挑边，消除原来半米宽的台阶。
    if (top) {
      position.setX(i, x - Math.sign(x) * 0.445)
      position.setY(i, y - Math.sign(y) * 0.545)
    }
    const horizontal = Math.abs(normal.getX(i)) > 0.5 ? y : x
    uv.setXY(i, horizontal / 8 + offset, top ? 1 : 0)
  }
  geometry.computeVertexNormals()
  return geometry
}

export function buildTheaterDetails(blocks) {
  const scene = new Scene()
  const materials = {
    stone: new MeshStandardMaterial({ map: limestoneTexture(), color: 0xdac9ae, roughness: 0.86 }),
    glass: new MeshStandardMaterial({ color: 0x437c86, metalness: 0.49, roughness: 0.13, envMapIntensity: 1.35 }),
    steel: new MeshStandardMaterial({ color: 0x465761, metalness: 0.55, roughness: 0.36 }),
    trim: new MeshStandardMaterial({ color: 0xe2ddcd, metalness: 0.28, roughness: 0.46 }),
    roof: new MeshStandardMaterial({ color: 0x87979c, roughness: 0.63 }),
  }
  const parts = { stone: [], glass: [], steel: [], trim: [], roof: [] }
  const finishes = {
    hall: 'glass', skylight: 'glass', cornice: 'steel', transom: 'steel',
    mullion: 'steel', roofInset: 'roof', podium: 'roof', terrace: 'stone',
  }
  for (const { part, x, y, width, depth, base, height } of blocks) {
    const thickness = height - base
    const kind = finishes[part] || 'trim'
    const geometry = part === 'terrace'
      ? stoneCourse(width, depth, thickness, Math.floor(base / 2) % 2 * 0.125)
      : new BoxGeometry(width, depth, thickness)
    parts[kind].push(geometry.translate(x, y, base + thickness / 2))
  }
  for (const side of [-1, 1]) {
    // 入口门框与檐下格栅只在近景绘制。
    for (let x = -20; x <= 20; x += 2) {
      parts.trim.push(new BoxGeometry(0.14, 0.48, 4.2).translate(x, side * 36.3, 2.7))
    }
    parts.trim.push(new BoxGeometry(40, 0.5, 0.2).translate(0, side * 36.3, 4.8))
    for (let x = -30; x <= 30; x += 2) {
      parts.trim.push(new BoxGeometry(0.16, 1.3, 2.7).translate(x, side * 36.6, 20.35))
    }
    for (let x = -17; x <= 17; x += 2) {
      parts.steel.push(new BoxGeometry(0.1, 72, 0.12).translate(side * 53 + x, 0, 22.55))
    }
  }
  for (let y = -24; y <= 24; y += 6) {
    parts.steel.push(new BoxGeometry(49, 0.18, 0.18).translate(0, y, 23.68))
  }
  for (const [name, pieces] of Object.entries(parts)) {
    const mesh = new Mesh(mergeGeometries(pieces), materials[name])
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    scene.add(mesh)
    for (const piece of pieces) piece.dispose()
  }
  return scene
}
