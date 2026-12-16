FROM node:24.23.0-alpine
LABEL author="internxt"

WORKDIR /

# Add useful packages
RUN apk add git curl

COPY . ./

# Install deps
RUN npm ci && npm run build && npm prune --omit=dev && npm cache clean --force

# Create prometheus directories
RUN mkdir -p /mnt/prometheusvol{1,2}

# Start server
CMD node /dist/index.js
