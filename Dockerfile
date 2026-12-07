FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src
ENTRYPOINT ["node", "./bin/pg-migration-lint-mcp.mjs"]
