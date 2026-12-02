# Build stage
FROM node:20-alpine AS build

# Set working directory
WORKDIR /app

# Copy package.json and package-lock.json
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY . .

RUN npx prisma generate
# Build application
RUN npm run build

# Production stage
FROM node:20-alpine AS production
RUN apk add --no-cache rclone

# Set working directory
WORKDIR /app

# Set NODE_ENV to production
ENV NODE_ENV=production

# Create non-root user first so COPY --chown avoids a slow recursive chown layer
RUN addgroup -S appuser && adduser -S appuser -G appuser && chown appuser:appuser /app

# Copy built assets from build stage
COPY --from=build --chown=appuser:appuser /app/dist ./dist
COPY --from=build --chown=appuser:appuser /app/node_modules ./node_modules
COPY --from=build --chown=appuser:appuser /app/package*.json ./

# Switch to non-root user
USER appuser

# Expose port
EXPOSE 5000

# Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q --spider http://127.0.0.1:5000/health || exit 1

# Set entrypoint
CMD ["node", "dist/index.js"]
