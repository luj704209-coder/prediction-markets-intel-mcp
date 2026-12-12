FROM apify/actor-node:24 AS builder

COPY --chown=myuser:myuser package*.json ./

RUN if [ -f package-lock.json ]; then npm ci --include=dev --audit=false; else npm install --include=dev --audit=false; fi

COPY --chown=myuser:myuser . ./

RUN npm run build

FROM apify/actor-node:24

COPY --chown=myuser:myuser package*.json ./

RUN npm --quiet set progress=false \
    && if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi \
    && rm -rf ~/.npm

COPY --from=builder --chown=myuser:myuser /usr/src/app/dist ./dist
COPY --chown=myuser:myuser . ./

CMD ["node", "dist/main.js"]
