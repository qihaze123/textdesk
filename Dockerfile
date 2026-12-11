FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node package.json *.js ./
COPY --chown=node:node public ./public
COPY --chown=node:node terminal ./terminal
RUN mkdir /app/data && chown node:node /app/data
USER node
ENV HOST=0.0.0.0 PORT=3270
EXPOSE 3270
CMD ["node", "server.js"]
