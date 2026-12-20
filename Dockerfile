# ChargeLink 示范部署镜像：Stage 1 构建前端静态包，Stage 2 运行 FastAPI 后端并托管 frontend/dist。
# 构建：docker build -t chargelink:local .
# 运行：推荐通过 docker-compose.yml 注入数据库与账号等环境变量，镜像内不写入任何密钥。

# ---------- Stage 1：构建 frontend/dist ----------
FROM node:20-alpine AS frontend-build
WORKDIR /build

# 先复制依赖清单，利用 Docker 层缓存加速重复构建（根工程使用 npm workspaces）
COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/package.json
RUN npm ci --no-audit --no-fund

COPY frontend ./frontend
RUN npm run build --workspace frontend

# ---------- Stage 2：最小 Python 运行态 ----------
FROM python:3.12-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    CHARGELINK_ASSET_ROOT=/app/assets

WORKDIR /app

# 非 root 运行账号，降低容器逃逸后的权限面
RUN groupadd --system app \
    && useradd --system --gid app --no-create-home --shell /usr/sbin/nologin app

# 先安装后端依赖，requirements 不变时可复用缓存
COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

# 仅复制后端代码与前端生产包；.dockerignore 已排除 .env*、.venv、__pycache__ 等本机文件
COPY --chown=app:app backend ./backend
COPY --from=frontend-build --chown=app:app /build/frontend/dist ./frontend/dist

# 资产目录保持为空目录，由 docker-compose 通过只读卷挂载到 /app/assets（仓库不携带外部数据）
RUN mkdir -p /app/assets && chown app:app /app/assets

USER app
EXPOSE 8000

# 直接使用 Python 标准库探活，无需在 slim 镜像额外安装 curl/wget
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import sys, urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3).status == 200 else 1)"

CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000"]
