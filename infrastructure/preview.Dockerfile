FROM node:24-alpine
LABEL author="internxt"

WORKDIR /usr/app

COPY package*.json ./

RUN npm ci

COPY . ./

CMD npm run dev
