import { computed, ref, shallowRef, watch } from 'vue'

function disposeCampus(scene) {
  scene.traverse(object => {
    if (!object.isMesh) return
    object.geometry.dispose()
    object.material.dispose()
  })
}

// 同一视口内切换原版仅切换显示，离开校园或关闭图层才释放网格。
export function useXcuCampus(visible) {
  const original = ref(false)
  const scene = shallowRef(null)
  const failed = ref(false)
  watch(visible, async (show, _, onCleanup) => {
    original.value = false
    failed.value = false
    if (!show) return
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => {
      controller.abort()
      if (scene.value) disposeCampus(scene.value)
      scene.value = null
    })
    try {
      const [response, { GLTFLoader }] = await Promise.all([
        fetch('/api/city3d/weidu/xcu.glb', { signal }),
        import('three/addons/loaders/GLTFLoader.js'),
      ])
      if (!response.ok) throw new Error(`校园资产请求失败 HTTP ${response.status}`)
      const data = await response.arrayBuffer()
      if (signal.aborted) return
      const model = await new GLTFLoader().parseAsync(data, '')
      if (signal.aborted || !model.scene.getObjectByProperty('isMesh', true)) {
        disposeCampus(model.scene)
        if (signal.aborted) return
        throw new Error('校园文件中没有可绘制网格')
      }
      model.scene.rotation.x = Math.PI / 2
      model.scene.traverse(object => {
        if (!object.isMesh) return
        object.castShadow = true
        object.receiveShadow = true
      })
      scene.value = model.scene
    } catch (error) {
      if (signal.aborted) return
      failed.value = true
      console.warn('校园模型不可用，保留原始建筑。', error)
    }
  })
  const campusModel = computed(() => original.value || !visible.value ? null : scene.value)
  return { campusModel, original, failed }
}
