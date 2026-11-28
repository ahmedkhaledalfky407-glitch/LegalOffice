# LegalOffice — application server image (serves the web app + AI assistant)
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY server ./server
COPY dist ./dist
EXPOSE 8080
ENV PORT=8080
CMD ["node", "server/app-server.mjs"]
