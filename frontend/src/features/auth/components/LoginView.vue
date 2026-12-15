<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { login } from '../api/authApi.js'
import LoginChargingLineArt from './LoginChargingLineArt.vue'

const props = defineProps({
  // 会话过期或退出登录后，显示路由守卫传入的提示；首次正常打开保持静默。
  initialMessage: {
    type: String,
    default: '',
  },
  // 当前默认数据集研究区名称，后期导入其他外部区域数据时可由外层动态传入。
  activeRegionName: {
    type: String,
    default: '许昌市魏都区',
  },
  isDarkTheme: Boolean,
})

const emit = defineEmits(['login-success', 'toggle-theme'])

const username = ref('admin')
const password = ref('')
const showPassword = ref(false)
const submitting = ref(false)
const loginSucceeded = ref(false)
const errorMessage = ref('')
let loginController = null

onBeforeUnmount(() => {
  loginController?.abort()
  loginController = null
})

async function handleSubmit() {
  const trimmedUser = username.value.trim()
  if (!trimmedUser || !password.value) {
    errorMessage.value = '请输入用户名和密码后再登录'
    return
  }

  loginController?.abort()
  const controller = new AbortController()
  loginController = controller
  submitting.value = true
  errorMessage.value = ''

  try {
    const data = await login({
      username: trimmedUser,
      password: password.value,
      signal: controller.signal,
    })
    if (controller.signal.aborted) return
    password.value = ''
    loginSucceeded.value = true
    emit('login-success', data?.user || { username: trimmedUser })
  } catch (error) {
    if (error?.name === 'AbortError') return
    loginSucceeded.value = false
    errorMessage.value = error?.message || '登录失败，请检查账号配置或后端服务后重试'
  } finally {
    if (loginController === controller) {
      loginController = null
    }
    submitting.value = false
  }
}
</script>

<template>
  <main class="login-page-shell" :class="{ 'is-dark': props.isDarkTheme }">
    <div class="login-card">
      <button
        class="login-theme-toggle"
        type="button"
        :aria-label="props.isDarkTheme ? '切换浅色主题' : '切换深色主题'"
        :title="props.isDarkTheme ? '切换浅色主题' : '切换深色主题'"
        @click="emit('toggle-theme')"
      >
        <svg v-if="props.isDarkTheme" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
        </svg>
        <svg v-else viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20.8 14.2A8.8 8.8 0 0 1 9.8 3.3a9 9 0 1 0 11 10.9Z" />
        </svg>
      </button>

      <div class="login-visual">
        <LoginChargingLineArt :dark="props.isDarkTheme" class="login-visual-image" />
        <div class="login-visual-caption">
          <p class="login-project-name">新能源汽车充电设施空间规划</p>
          <p class="login-region-sub">
            支持多区域空间数据接入<template v-if="props.activeRegionName"> · 当前示例：{{ props.activeRegionName }}</template>
          </p>
        </div>
      </div>

      <section class="login-panel" aria-labelledby="login-heading">
        <div class="login-panel-content">
          <header class="login-header">
            <span class="login-logo-badge" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d="M13.2 2.5 5.4 13.4h5.4L9.4 21.5l7.8-10.9h-5.4l1.4-8.1Z" fill="currentColor" />
              </svg>
            </span>
            <h1 id="login-heading" class="login-title">登录 ChargeLink</h1>
          </header>

          <form class="login-form" @submit.prevent="handleSubmit">
            <div class="login-field">
              <label class="field-label" for="login-username">用户名</label>
              <div class="input-wrap">
                <input
                  id="login-username"
                  v-model="username"
                  type="text"
                  autocomplete="username"
                  placeholder="输入用户名（如 admin）"
                  :disabled="submitting"
                />
              </div>
            </div>

            <div class="login-field">
              <label class="field-label" for="login-password">密码</label>
              <div class="input-wrap">
                <input
                  id="login-password"
                  v-model="password"
                  :type="showPassword ? 'text' : 'password'"
                  autocomplete="current-password"
                  placeholder="输入密码"
                  :disabled="submitting"
                />
                <button
                  type="button"
                  class="eye-toggle-btn"
                  :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                  @click="showPassword = !showPassword"
                >
                  <svg v-if="showPassword" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z"
                      stroke="currentColor"
                      stroke-width="1.3"
                    />
                    <circle cx="8" cy="8" r="1.8" stroke="currentColor" stroke-width="1.3" />
                  </svg>
                  <svg v-else viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M2.2 2.2 13.8 13.8M4.1 5.2C2.6 6.4 1.8 8 1.8 8s2.3 4.2 6.2 4.2c1.2 0 2.3-.4 3.2-.9M6.6 4c.5-.1.9-.2 1.4-.2 3.9 0 6.2 4.2 6.2 4.2s-.7 1.3-1.8 2.4"
                      stroke="currentColor"
                      stroke-width="1.3"
                      stroke-linecap="round"
                    />
                  </svg>
                </button>
              </div>
            </div>

            <p
              v-if="errorMessage || props.initialMessage"
              class="login-notice"
              :class="{ 'is-error': errorMessage }"
              :role="errorMessage ? 'alert' : 'status'"
            >
              {{ errorMessage || props.initialMessage }}
            </p>

            <button
              type="submit"
              class="login-submit-btn"
              :class="{ 'is-busy': submitting, 'is-done': loginSucceeded }"
              :disabled="submitting || loginSucceeded"
            >
              <span v-if="submitting" class="login-btn-spinner" aria-hidden="true"></span>
              <span>{{ loginSucceeded ? '已进入工作台' : (submitting ? '正在校验身份…' : '登录') }}</span>
            </button>
          </form>
        </div>
      </section>
    </div>
  </main>
</template>

<style scoped>
.login-page-shell {
  --login-card-bg: #fff;
  --login-input-bg: #f6f7f9;
  --login-input-border: #d9dde5;
  --login-label: #30343c;
  --login-muted: #575f6c;
  --login-accent: var(--accent);
  --login-accent-hover: var(--accent-hover);
  --login-action-text: #fff;
  --login-error: #b42338;

  position: fixed;
  inset: 0;
  display: grid;
  overflow: auto;
  padding: clamp(16px, 3.5vw, 48px);
  background: var(--surface-page);
  color: var(--text-primary);
}

.login-page-shell.is-dark {
  --login-card-bg: #0d1010;
  --login-input-bg: #191d1a;
  --login-input-border: #3d453f;
  --login-label: #e2e7e2;
  --login-muted: #adb5ac;
  --login-accent: #b2c49c;
  --login-accent-hover: #c6d3b6;
  --login-action-text: #101510;
  --login-error: #ffb2b9;

  background: #232620;
}

.login-card {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr);
  width: min(100%, 1140px);
  min-height: clamp(510px, calc(100dvh - 96px), 700px);
  margin: auto;
  padding: 12px;
  border: 1px solid var(--border-hairline);
  border-radius: 24px;
  background: var(--login-card-bg);
  box-shadow: var(--shadow-popover);
}

.login-theme-toggle {
  position: absolute;
  z-index: 1;
  top: 24px;
  right: 24px;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid rgba(24, 24, 27, 0.1);
  border-radius: 999px;
  background: rgba(244, 245, 248, 0.78);
  backdrop-filter: blur(12px);
  color: var(--login-muted);
  cursor: pointer;
  transition: background-color 150ms var(--ease-out), border-color 150ms var(--ease-out), color 150ms var(--ease-out), transform 140ms var(--ease-out);
}

.is-dark .login-theme-toggle {
  border-color: rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
}

.login-theme-toggle svg {
  width: 19px;
  height: 19px;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-width: 1.6;
}

.login-visual {
  position: relative;
  display: grid;
  align-items: end;
  isolation: isolate;
  overflow: hidden;
  border-radius: 15px;
  background: #f0f1ee;
}

.login-visual-image,
.login-visual::after {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.login-visual-image {
  object-fit: cover;
  object-position: center 42%;
}

.login-visual::after {
  content: '';
  background: linear-gradient(180deg, transparent 62%, rgba(240, 241, 238, 0.92) 86%, #f0f1ee);
}

.is-dark .login-visual {
  background: #141715;
}

.is-dark .login-visual::after {
  background: linear-gradient(180deg, transparent 62%, rgba(20, 23, 21, 0.88) 86%, #141715);
}

.login-visual-caption {
  position: relative;
  z-index: 1;
  padding: clamp(26px, 3.6vw, 48px) clamp(24px, 3.35vw, 44px) clamp(32px, 4vw, 52px);
  color: #18181b;
}

.is-dark .login-visual-caption {
  color: #f1f3ef;
}

.login-project-name {
  margin: 0;
  font-size: clamp(21px, 2.05vw, 29px);
  font-weight: 680;
  line-height: 1.32;
  letter-spacing: -0.02em;
  text-wrap: balance;
}

.login-region-sub {
  margin: 10px 0 0;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.5;
  color: #52525b;
}

.is-dark .login-region-sub {
  color: #a1a1aa;
}

.login-panel {
  display: grid;
  place-items: center;
  padding: 48px clamp(28px, 4.5vw, 64px);
}

.login-panel-content {
  width: min(100%, 352px);
}

.login-header {
  margin-bottom: 30px;
}

.login-logo-badge {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  margin-bottom: 17px;
  border: 1px solid var(--login-input-border);
  border-radius: 12px;
  background: var(--login-input-bg);
  color: var(--login-accent);
}

.login-logo-badge svg {
  width: 23px;
  height: 23px;
}

.login-title {
  margin: 0;
  font-size: clamp(25px, 2.5vw, 36px);
  font-weight: 650;
  line-height: 1.2;
  letter-spacing: -0.035em;
}

.login-form,
.login-field {
  display: flex;
  flex-direction: column;
}

.login-form {
  gap: 18px;
}

.login-field {
  gap: 7px;
}

.field-label {
  color: var(--login-label);
  font-size: 13px;
  font-weight: 600;
}

.input-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 46px;
  padding: 0 12px;
  border: 1px solid var(--login-input-border);
  border-radius: 9px;
  background: var(--login-input-bg);
  transition: border-color 0.16s ease;
}

.input-wrap:focus-within {
  border-color: var(--login-accent);
}

.input-wrap input {
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 14px;
}

.input-wrap input::placeholder {
  color: var(--login-muted);
}

.eye-toggle-btn {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--login-muted);
  cursor: pointer;
}

.eye-toggle-btn svg {
  width: 16px;
  height: 16px;
}

.eye-toggle-btn:hover,
.login-theme-toggle:hover {
  background: var(--login-input-bg);
  color: var(--text-primary);
}

.eye-toggle-btn:focus-visible,
.login-theme-toggle:focus-visible,
.login-submit-btn:focus-visible {
  outline: 2px solid var(--login-accent);
  outline-offset: 3px;
}

.login-notice {
  margin: -5px 0 0;
  color: var(--login-muted);
  font-size: 12px;
  line-height: 1.5;
}

.login-notice.is-error {
  color: var(--login-error);
}

.login-submit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 46px;
  margin-top: 3px;
  border: 0;
  border-radius: 10px;
  background: var(--login-accent);
  color: var(--login-action-text);
  font-size: 14px;
  font-weight: 650;
  cursor: pointer;
  transition: background-color 160ms var(--ease-out), transform 140ms var(--ease-out), opacity 160ms var(--ease-out);
}

.login-submit-btn.is-done {
  background: #059669;
  color: #ffffff;
}

.login-btn-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: loginSpin 0.7s linear infinite;
}

@keyframes loginSpin {
  to {
    transform: rotate(360deg);
  }
}

.login-submit-btn:hover:not(:disabled) {
  background: var(--login-accent-hover);
}

.login-submit-btn:disabled {
  opacity: 0.68;
  cursor: wait;
}

@media (prefers-reduced-motion: reduce) {
  .input-wrap,
  .login-submit-btn {
    transition: none;
  }
}
</style>
