// Empty stub for `vite` dev-only dynamic import in server.ts when bundling for Cloudflare Workers.
// Production & staging Workers serve pre-built static assets via Cloudflare ASSETS binding.
export async function createServer(): Promise<never> {
  throw new Error('Vite dev middleware is disabled in Cloudflare Workers runtime.');
}
