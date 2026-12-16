FROM node:24-alpine
LABEL author="internxt"

WORKDIR /usr/app

COPY package*.json ./
COPY scripts/check-package-manager.js ./scripts/

RUN npm ci

COPY . ./

CMD npm run dev
