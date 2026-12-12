FROM node:24-bookworm-slim
WORKDIR /opt/copperroute
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY extension.mjs policy.json ./
COPY src/ ./src/
ENV PI_CODING_AGENT_DIR=/tmp/copperroute-pi
WORKDIR /work
ENTRYPOINT ["/opt/copperroute/node_modules/.bin/pi", "--no-extensions", "--no-skills", "--extension", "/opt/copperroute/extension.mjs"]
