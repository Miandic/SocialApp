FROM node:24-alpine

WORKDIR /home/node/app
RUN chown node:node .
USER node
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm ci --no-audit --no-fund
COPY scripts/copy-emoji.mjs ./scripts/
RUN npm run copy-emoji

# Compose mounts the editable sources without shadowing Linux node_modules.
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--strictPort"]
