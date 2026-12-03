/** @type {import('next').NextConfig} */
export default {
  // Vercel only bundles files that are traced. lib/questions.ts reads these at runtime.
  outputFileTracingIncludes: {
    "/v1/**": ["./data/questions/**"],
    "/api/**": ["./data/questions/**"],
  },
};
