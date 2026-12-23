FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
COPY server/chrome.js server/browser-agent.js ./server/
COPY server/capture ./server/capture
RUN mkdir /browser && chown node:node /browser
ENV BROWSER_DIR=/browser HOME=/tmp
USER node
CMD ["node", "server/browser-agent.js"]
