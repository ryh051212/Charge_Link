import fs from 'node:fs'
import path from 'node:path'

// 零外部依赖的 Shapefile (.shp + .dbf) 流式空间裁剪读取工具：
// 通过文件描述符按记录分块读取 .shp 并仅对命中 bbox 的记录随机定位读取 .dbf，
// 支持数百 MB 至数 GB 省域/大城市 Shapefile 切片而不触发整包内存峰值。

function readExact(fd, buffer, length, position) {
  let totalRead = 0
  while (totalRead < length) {
    const bytes = fs.readSync(fd, buffer, totalRead, length - totalRead, position + totalRead)
    if (bytes <= 0) break
    totalRead += bytes
  }
  return totalRead
}

function decodeDbfHeaderFromFd(dbfFd, dbfSize) {
  if (dbfSize < 32) {
    throw new Error('DBF 文件头不完整')
  }
  const baseHeader = Buffer.allocUnsafe(32)
  readExact(dbfFd, baseHeader, 32, 0)
  const numRecords = baseHeader.readInt32LE(4)
  const headerLength = baseHeader.readInt16LE(8)
  const recordLength = baseHeader.readInt16LE(10)

  const fieldBufLen = Math.max(0, Math.min(dbfSize, headerLength) - 32)
  const fieldBuf = Buffer.allocUnsafe(fieldBufLen)
  if (fieldBufLen > 0) {
    readExact(dbfFd, fieldBuf, fieldBufLen, 32)
  }

  const fields = []
  for (let offset = 0; offset + 32 <= fieldBuf.length && fieldBuf[offset] !== 0x0d; offset += 32) {
    const name = fieldBuf.toString('ascii', offset, offset + 11).replace(/\0.*$/, '').trim()
    const type = String.fromCharCode(fieldBuf[offset + 11])
    const length = fieldBuf[offset + 16]
    const decimal = fieldBuf[offset + 17]
    fields.push({ name, type, length, decimal })
  }
  return { numRecords, headerLength, recordLength, fields }
}

function readDbfRecordFromFd(dbfFd, dbfSize, meta, recordIndex, recordBuf) {
  const start = meta.headerLength + recordIndex * meta.recordLength
  if (start + meta.recordLength > dbfSize) return null
  const got = readExact(dbfFd, recordBuf, meta.recordLength, start)
  if (got < meta.recordLength) return null
  // 0x2A ('*') 表示 DBF 逻辑删除记录
  if (recordBuf[0] === 0x2a) return null

  let pos = 1
  const props = {}
  for (const field of meta.fields) {
    const raw = recordBuf.toString('utf8', pos, pos + field.length).replace(/\0/g, '').trim()
    pos += field.length
    if (field.type === 'N' || field.type === 'F') {
      const num = raw === '' ? null : Number(raw)
      props[field.name] = Number.isFinite(num) ? num : null
    } else if (field.type === 'L') {
      if (raw === 'T' || raw === 't' || raw === 'Y' || raw === 'y') props[field.name] = true
      else if (raw === 'F' || raw === 'f' || raw === 'N' || raw === 'n') props[field.name] = false
      else props[field.name] = null
    } else {
      props[field.name] = raw
    }
  }
  return props
}

function bboxIntersects(a, b) {
  if (!b) return true
  return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3])
}

function signedRingArea(ring) {
  let area2 = 0
  for (let i = 0; i < ring.length - 1; i += 1) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[i + 1]
    area2 += x1 * y2 - x2 * y1
  }
  return area2 / 2
}

function buildPolygonGeometry(parts) {
  if (parts.length === 0) return null
  if (parts.length === 1) {
    return { type: 'Polygon', coordinates: [parts[0]] }
  }
  // Shapefile 约定：顺时针（带符号面积 < 0）为外环，逆时针（> 0）为内洞
  const polygons = []
  let currentOuter = null
  for (const ring of parts) {
    if (signedRingArea(ring) <= 0 || !currentOuter) {
      currentOuter = [ring]
      polygons.push(currentOuter)
    } else {
      currentOuter.push(ring)
    }
  }
  if (polygons.length === 1) {
    return { type: 'Polygon', coordinates: polygons[0] }
  }
  return { type: 'MultiPolygon', coordinates: polygons }
}

/**
 * 流式读取指定 Shapefile 图层并可选按 bbox = [minLng, minLat, maxLng, maxLat] 过滤要素，
 * 返回标准 WGS84 GeoJSON FeatureCollection。
 */
export function readShapefileAsGeoJSON(shpBasePath, { bbox = null, filter = null } = {}) {
  const cleanBase = shpBasePath.replace(/\.(shp|dbf)$/i, '')
  const shpPath = `${cleanBase}.shp`
  const dbfPath = `${cleanBase}.dbf`
  if (!fs.existsSync(shpPath) || !fs.existsSync(dbfPath)) {
    throw new Error(`未找到 Shapefile 配套文件：${path.basename(cleanBase)}.shp/.dbf`)
  }

  const shpSize = fs.statSync(shpPath).size
  const dbfSize = fs.statSync(dbfPath).size
  const shpFd = fs.openSync(shpPath, 'r')
  const dbfFd = fs.openSync(dbfPath, 'r')

  try {
    const dbfMeta = decodeDbfHeaderFromFd(dbfFd, dbfSize)
    const dbfRecBuf = Buffer.allocUnsafe(Math.max(1, dbfMeta.recordLength))
    const recHeaderBuf = Buffer.allocUnsafe(8)
    const peekBuf = Buffer.allocUnsafe(36)
    let bodyBuf = Buffer.allocUnsafe(64 * 1024)

    const features = []
    let offset = 100
    let recordIdx = 0

    while (offset + 8 <= shpSize && recordIdx < dbfMeta.numRecords) {
      if (readExact(shpFd, recHeaderBuf, 8, offset) < 8) break
      const recLenBytes = recHeaderBuf.readInt32BE(4) * 2
      const bodyPos = offset + 8
      if (recLenBytes < 4 || bodyPos + recLenBytes > shpSize) break

      // 先仅预读记录前 36 字节（shapeType + 坐标/bbox），未命中 bbox 直接跳过整条几何读取
      const peekLen = Math.min(36, recLenBytes)
      if (readExact(shpFd, peekBuf, peekLen, bodyPos) < 4) break
      const shapeType = peekBuf.readInt32LE(0)

      let geometry = null
      let hit = false

      if ((shapeType === 1 || shapeType === 11 || shapeType === 21) && peekLen >= 20) {
        const lng = peekBuf.readDoubleLE(4)
        const lat = peekBuf.readDoubleLE(12)
        hit = bboxIntersects([lng, lat, lng, lat], bbox)
        if (hit) {
          geometry = { type: 'Point', coordinates: [Number(lng.toFixed(7)), Number(lat.toFixed(7))] }
        }
      } else if ((shapeType === 3 || shapeType === 5 || shapeType === 13 || shapeType === 15) && peekLen >= 36) {
        const xMin = peekBuf.readDoubleLE(4)
        const yMin = peekBuf.readDoubleLE(12)
        const xMax = peekBuf.readDoubleLE(20)
        const yMax = peekBuf.readDoubleLE(28)
        hit = bboxIntersects([xMin, yMin, xMax, yMax], bbox)
        if (hit) {
          if (bodyBuf.length < recLenBytes) {
            bodyBuf = Buffer.allocUnsafe(recLenBytes)
          }
          if (readExact(shpFd, bodyBuf, recLenBytes, bodyPos) < recLenBytes) break
          const numParts = bodyBuf.readInt32LE(36)
          const numPoints = bodyBuf.readInt32LE(40)
          const partsOffset = 44
          const pointsOffset = partsOffset + numParts * 4
          const partStarts = []
          for (let p = 0; p < numParts; p += 1) {
            partStarts.push(bodyBuf.readInt32LE(partsOffset + p * 4))
          }

          const ringsOrLines = []
          for (let p = 0; p < numParts; p += 1) {
            const startIdx = partStarts[p]
            const endIdx = p + 1 < numParts ? partStarts[p + 1] : numPoints
            const coords = []
            for (let i = startIdx; i < endIdx; i += 1) {
              const ptOff = pointsOffset + i * 16
              if (ptOff + 16 > recLenBytes) break
              const x = bodyBuf.readDoubleLE(ptOff)
              const y = bodyBuf.readDoubleLE(ptOff + 8)
              coords.push([Number(x.toFixed(7)), Number(y.toFixed(7))])
            }
            if (coords.length >= 2) ringsOrLines.push(coords)
          }

          if (shapeType === 3 || shapeType === 13) {
            if (ringsOrLines.length === 1) {
              geometry = { type: 'LineString', coordinates: ringsOrLines[0] }
            } else if (ringsOrLines.length > 1) {
              geometry = { type: 'MultiLineString', coordinates: ringsOrLines }
            }
          } else {
            geometry = buildPolygonGeometry(ringsOrLines)
          }
        }
      }

      if (hit && geometry) {
        const props = readDbfRecordFromFd(dbfFd, dbfSize, dbfMeta, recordIdx, dbfRecBuf)
        if (props && (!filter || filter(props, geometry))) {
          features.push({
            type: 'Feature',
            geometry,
            properties: props,
          })
        }
      }

      offset = bodyPos + recLenBytes
      recordIdx += 1
    }

    return {
      type: 'FeatureCollection',
      features,
    }
  } finally {
    fs.closeSync(shpFd)
    fs.closeSync(dbfFd)
  }
}
