import assert from 'node:assert/strict'
import test from 'node:test'
import { toMapCoordinate } from '../../frontend/src/features/map/config/basemaps.js'
import { useMapLocation } from '../../frontend/src/features/map/composables/useMapLocation.js'

function createFakeMarkerRecorder() {
  const created = []
  class FakeMarker {
    constructor(options) {
      this.options = options
      this.coords = null
      this.addedTo = null
      this.removed = false
      created.push(this)
    }
    setLngLat(coords) {
      this.coords = coords
      return this
    }
    addTo(map) {
      this.addedTo = map
      return this
    }
    remove() {
      this.removed = true
    }
  }
  return { FakeMarker, created }
}

test('useMapLocation locates user on WGS84, converts to GCJ-02, flies map and disposes cleanly', () => {
  const flyCalls = []
  const fakeMap = { flyTo: options => flyCalls.push(options) }
  const controller = new AbortController()
  const { FakeMarker, created } = createFakeMarkerRecorder()

  const fakePlatform = {
    isSecureContext: true,
    navigator: {
      geolocation: {
        getCurrentPosition(onSuccess) {
          onSuccess({ coords: { longitude: 113.85, latitude: 34.04 } })
        },
      },
    },
  }

  const locateSuccessCalls = []
  const location = useMapLocation({
    getMap: () => fakeMap,
    signal: controller.signal,
    Marker: FakeMarker,
    platform: fakePlatform,
    onLocateSuccess: coords => locateSuccessCalls.push(coords),
  })

  location.locateUser({ isInitial: true })

  assert.equal(location.locating.value, false)
  assert.equal(location.locationError.value, '')
  assert.deepEqual(location.userLocationWgs84.value, [113.85, 34.04])
  assert.deepEqual(locateSuccessCalls, [[113.85, 34.04]])

  const expectedGcj02 = toMapCoordinate([113.85, 34.04], 'street')
  assert.equal(created.length, 1)
  assert.deepEqual(created[0].coords, expectedGcj02)
  assert.equal(created[0].addedTo, fakeMap)
  assert.equal(flyCalls.length, 1)
  assert.deepEqual(flyCalls[0].center, expectedGcj02)
  assert.equal(flyCalls[0].zoom, 15)

  location.disposeLocation()
  assert.equal(created[0].removed, true)
})

test('useMapLocation handles denied permission with initial fallback and ignores aborted callbacks', () => {
  let fallbackCalled = 0
  const fakeMap = { flyTo: () => {} }
  const controller = new AbortController()
  const { FakeMarker } = createFakeMarkerRecorder()

  let savedFailure = null
  const location = useMapLocation({
    getMap: () => fakeMap,
    signal: controller.signal,
    Marker: FakeMarker,
    platform: {
      isSecureContext: true,
      navigator: {
        geolocation: {
          getCurrentPosition(_onSuccess, onError) {
            savedFailure = onError
          },
        },
      },
    },
    onInitialFailed: () => {
      fallbackCalled += 1
    },
  })

  location.locateUser({ isInitial: true })
  assert.equal(location.locating.value, true)

  savedFailure({ code: 1 })
  assert.equal(location.locating.value, false)
  assert.match(location.locationError.value, /允许位置权限/)
  assert.equal(fallbackCalled, 1)

  location.dismissLocationError()
  assert.equal(location.locationError.value, '')

  // 卸载取消后即使迟到回调到达也不再修改状态
  location.locateUser({ isInitial: false })
  controller.abort()
  savedFailure({ code: 3 })
  assert.equal(location.locationError.value, '')
})

test('useMapLocation guards insecure context and missing geolocation API', () => {
  const controller = new AbortController()
  const fakeMap = { flyTo: () => {} }

  const insecure = useMapLocation({
    getMap: () => fakeMap,
    signal: controller.signal,
    platform: { isSecureContext: false },
  })
  insecure.locateUser()
  assert.match(insecure.locationError.value, /localhost 或 HTTPS/)

  const unsupported = useMapLocation({
    getMap: () => fakeMap,
    signal: controller.signal,
    platform: { isSecureContext: true, navigator: {} },
  })
  unsupported.locateUser()
  assert.match(unsupported.locationError.value, /不支持地理定位/)
})
