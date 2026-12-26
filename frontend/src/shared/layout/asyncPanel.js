import { defineAsyncComponent, defineComponent, h } from 'vue'

/**
 * 异步模块加载失败时的可见降级提示卡片（避免页面脚本拉取失败时侧栏/面板静默空白）。
 * 支持原位重试重新动态 import，或在版本更新导致旧 chunk 失效时一键刷新页面。
 */
export function createAsyncErrorFallback({ title = '页面模块', variant = 'island', onRetry = null } = {}) {
  const isIsland = variant === 'island'
  return defineComponent({
    name: 'AsyncPanelErrorFallback',
    setup() {
      const handleRetry = () => {
        if (typeof onRetry === 'function') {
          onRetry()
        } else if (typeof window !== 'undefined') {
          window.location.reload()
        }
      }
      const handleReload = () => {
        if (typeof window !== 'undefined') window.location.reload()
      }
      const containerStyle = isIsland
        ? {
            position: 'fixed',
            top: '68px',
            left: '64px',
            zIndex: 42,
            width: '300px',
            padding: '14px 16px',
            borderRadius: '14px',
            background: 'var(--surface-panel, rgba(255, 255, 255, 0.96))',
            color: 'var(--text-primary, #0f172a)',
            border: '1px solid rgba(220, 38, 38, 0.28)',
            boxShadow: '0 10px 30px rgba(15, 23, 42, 0.14)',
            backdropFilter: 'blur(12px)',
          }
        : {
            position: 'fixed',
            top: '68px',
            right: '18px',
            zIndex: 60,
            width: '300px',
            padding: '14px 16px',
            borderRadius: '14px',
            background: 'var(--surface-panel, rgba(255, 255, 255, 0.96))',
            color: 'var(--text-primary, #0f172a)',
            border: '1px solid rgba(220, 38, 38, 0.28)',
            boxShadow: '0 10px 30px rgba(15, 23, 42, 0.14)',
          }

      return () => h(
        'section',
        {
          class: 'async-panel-error-card',
          role: 'alert',
          'data-async-panel-error': 'true',
          style: containerStyle,
        },
        [
          h(
            'strong',
            { style: { display: 'block', fontSize: '13px', fontWeight: 600, color: '#b91c1c', marginBottom: '6px' } },
            `${title}加载失败`,
          ),
          h(
            'p',
            { style: { margin: '0 0 12px', fontSize: '12px', lineHeight: 1.5, color: 'var(--text-secondary, #475569)' } },
            '页面脚本未能正常拉取，可能是网络异常或系统已发布新版本。请尝试重新加载或刷新页面。',
          ),
          h('div', { style: { display: 'flex', gap: '8px' } }, [
            h(
              'button',
              {
                type: 'button',
                class: 'async-panel-retry-btn',
                onClick: handleRetry,
                style: {
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: 'none',
                  background: '#2563eb',
                  color: '#ffffff',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: 'pointer',
                },
              },
              '重试加载',
            ),
            h(
              'button',
              {
                type: 'button',
                class: 'async-panel-reload-btn',
                onClick: handleReload,
                style: {
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: '1px solid rgba(148, 163, 184, 0.45)',
                  background: 'transparent',
                  color: 'var(--text-primary, #0f172a)',
                  fontSize: '12px',
                  cursor: 'pointer',
                },
              },
              '刷新页面',
            ),
          ]),
        ],
      )
    },
  })
}

export function createAsyncPanelOptions(loader, { title = '页面模块', variant = 'island', onRetry = null } = {}) {
  return {
    loader,
    timeout: 20000,
    errorComponent: createAsyncErrorFallback({ title, variant, onRetry }),
    onError(_error, retry, fail, attempts) {
      if (attempts <= 1) {
        setTimeout(retry, 250)
      } else {
        fail()
      }
    },
  }
}

export function createAsyncPanel(loader, options = {}) {
  return defineAsyncComponent(createAsyncPanelOptions(loader, options))
}
