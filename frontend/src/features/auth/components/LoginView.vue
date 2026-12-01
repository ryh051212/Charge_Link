<script setup>
import { ref } from 'vue'
import { login } from '../api/authApi.js'

// 登录门禁视图（对照学校系统 #/login 卡片，沿用 Charge⚡Link 品牌与 Felt 玻璃视觉）：
// 仅在未登录或会话失效时渲染，阻止未认证前提前加载地图引擎与业务面板。

const props = defineProps({
  // 路由守卫拦截时带过来的提示文案（如“身份认证信息未提供”或“已退出登录”）
  initialMessage: {
    type: String,
    default: '',
  },
})

const emit = defineEmits(['login-success'])

const username = ref('admin')
const password = ref('')
const showPassword = ref(false)
const submitting = ref(false)
const errorMessage = ref('')

async function handleSubmit() {
  const trimmedUser = username.value.trim()
  if (!trimmedUser || !password.value) {
    errorMessage.value = '请输入用户名和密码'
    return
  }

  submitting.value = true
  errorMessage.value = ''

  try {
    const data = await login({
      username: trimmedUser,
      password: password.value,
    })
    password.value = ''
    emit('login-success', data?.user || { username: trimmedUser })
  } catch (error) {
    errorMessage.value = error?.message || '登录失败，请检查账号配置与后端状态'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="login-page-shell">
    <!-- 顶部轻量提醒条：模仿学校系统拦截跳转时的顶部提示 -->
    <div
      v-if="errorMessage || props.initialMessage"
      class="login-toast"
      :class="errorMessage ? 'is-error' : 'is-info'"
      role="alert"
    >
      {{ errorMessage || props.initialMessage }}
    </div>

    <section class="login-card" aria-labelledby="login-heading">
      <div class="login-logo-badge" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" class="login-logo-svg">
          <path
            d="M13.2 2.5 5.4 13.4h5.4L9.4 21.5l7.8-10.9h-5.4l1.4-8.1Z"
            fill="currentColor"
          />
        </svg>
      </div>

      <h1 id="login-heading" class="login-title">
        <span class="brand-charge">Charge</span><span class="brand-link">Link</span>
      </h1>
      <p class="login-subtitle">许昌市魏都区新能源汽车充电设施空间规划 </p>

      <form class="login-form" @submit.prevent="handleSubmit">
        <label class="login-field">
          <span class="field-label">用户名</span>
          <div class="input-wrap">
            <svg class="field-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="5.4" r="2.6" stroke="currentColor" stroke-width="1.35" />
              <path d="M3.2 13.4c.7-2.2 2.5-3.4 4.8-3.4s4.1 1.2 4.8 3.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            </svg>
            <input
              v-model="username"
              type="text"
              autocomplete="username"
              placeholder="输入用户名（如 admin）"
              :disabled="submitting"
            />
          </div>
        </label>

        <label class="login-field">
          <span class="field-label">密码</span>
          <div class="input-wrap">
            <svg class="field-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="3.2" y="7.1" width="9.6" height="6.4" rx="1.6" stroke="currentColor" stroke-width="1.35" />
              <path d="M5.4 7.1V5.3a2.6 2.6 0 1 1 5.2 0v1.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            </svg>
            <input
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              autocomplete="current-password"
              placeholder="密码"
              :disabled="submitting"
            />
            <button
              type="button"
              class="eye-toggle-btn"
              :aria-label="showPassword ? '隐藏密码' : '显示密码'"
              @click="showPassword = !showPassword"
            >
              <svg v-if="showPassword" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z" stroke="currentColor" stroke-width="1.3" />
                <circle cx="8" cy="8" r="1.8" stroke="currentColor" stroke-width="1.3" />
              </svg>
              <svg v-else viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M2.2 2.2 13.8 13.8M4.1 5.2C2.6 6.4 1.8 8 1.8 8s2.3 4.2 6.2 4.2c1.2 0 2.3-.4 3.2-.9M6.6 4c.5-.1.9-.2 1.4-.2 3.9 0 6.2 4.2 6.2 4.2s-.7 1.3-1.8 2.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </button>
          </div>
        </label>

        <button
          type="submit"
          class="login-submit-btn"
          :disabled="submitting"
        >
          {{ submitting ? '正在验证并签发 Cookie…' : '登录系统' }}
        </button>
      </form>

      
    </section>
  </div>
</template>

<style scoped>
.login-page-shell {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background:
    radial-gradient(circle at 20% 20%, rgba(37, 99, 235, 0.14), transparent 45%),
    radial-gradient(circle at 80% 80%, rgba(14, 165, 233, 0.12), transparent 45%),
    #f1f5f9;
  color: #0f172a;
}

.login-toast {
  position: fixed;
  top: 22px;
  max-width: 520px;
  padding: 9px 16px;
  border-radius: 999px;
  font-size: 12.5px;
  line-height: 1.4;
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.12);
}

.login-toast.is-info {
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid rgba(37, 99, 235, 0.28);
  color: #1d4ed8;
}

.login-toast.is-error {
  background: rgba(254, 242, 242, 0.96);
  border: 1px solid rgba(239, 68, 68, 0.35);
  color: #b91c1c;
}

.login-card {
  width: 410px;
  padding: 32px 30px 26px;
  border-radius: 18px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(22px) saturate(160%);
  box-shadow: 0 24px 54px rgba(15, 23, 42, 0.12);
  display: flex;
  flex-direction: column;
  align-items: center;
}

.login-logo-badge {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 12px;
}

.login-logo-svg {
  width: 24px;
  height: 24px;
}

.login-title {
  margin: 0;
  font-size: 24px;
  letter-spacing: -0.02em;
}

.brand-charge {
  font-weight: 700;
  color: #0f172a;
}

.brand-link {
  font-weight: 400;
  color: #475569;
}

.login-subtitle {
  margin: 6px 0 22px;
  font-size: 12.5px;
  color: #64748b;
  text-align: center;
}

.login-form {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.login-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: #334155;
}

.input-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: #ffffff;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.input-wrap:focus-within {
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.14);
}

.field-ico {
  width: 16px;
  height: 16px;
  color: #64748b;
  flex-shrink: 0;
}

.input-wrap input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  outline: none;
  font-size: 13.5px;
  color: #0f172a;
}

.eye-toggle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  background: transparent;
  color: #64748b;
  cursor: pointer;
}

.eye-toggle-btn svg {
  width: 16px;
  height: 16px;
}

.login-submit-btn {
  margin-top: 6px;
  height: 40px;
  border: none;
  border-radius: 10px;
  background: #2563eb;
  color: #ffffff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.login-submit-btn:hover:not(:disabled) {
  background: #1d4ed8;
}

.login-submit-btn:disabled {
  opacity: 0.65;
  cursor: wait;
}

.login-hint {
  margin: 18px 0 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: #64748b;
  text-align: center;
}

.login-hint code {
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.16);
  color: #1e293b;
}

:global(body.theme-dark) .login-page-shell {
  background:
    radial-gradient(circle at 20% 20%, rgba(37, 99, 235, 0.22), transparent 48%),
    #0b1120;
  color: #e2e8f0;
}

:global(body.theme-dark) .login-card {
  background: rgba(15, 23, 42, 0.88);
  border-color: rgba(148, 163, 184, 0.22);
}

:global(body.theme-dark) .brand-charge {
  color: #f8fafc;
}

:global(body.theme-dark) .brand-link,
:global(body.theme-dark) .login-subtitle,
:global(body.theme-dark) .login-hint {
  color: #94a3b8;
}

:global(body.theme-dark) .field-label {
  color: #cbd5e1;
}

:global(body.theme-dark) .input-wrap {
  background: rgba(15, 23, 42, 0.9);
  border-color: rgba(148, 163, 184, 0.3);
}

:global(body.theme-dark) .input-wrap input {
  color: #f8fafc;
}

:global(body.theme-dark) .login-hint code {
  background: rgba(148, 163, 184, 0.18);
  color: #e2e8f0;
}
</style>
