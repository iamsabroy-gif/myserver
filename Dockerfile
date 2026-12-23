FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
COPY samples ./samples
RUN mkdir /data /browser && chown node:node /data /browser
ENV DATA_DIR=/data HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
