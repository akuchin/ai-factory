# Run "DOCS_BASE=/docs/ pnpm docs:build" first. Then: docker build -t ai-factory-docs docs/site
FROM nginx:1.30.8-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY .vitepress/dist /usr/share/nginx/html/docs
