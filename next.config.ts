import type { NextConfig } from 'next';
import path from 'node:path';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Keep Next's file tracing inside this project. This avoids it selecting an
  // unrelated parent lockfile when the workspace lives in OneDrive.
  outputFileTracingRoot: path.join(process.cwd()),
  // Use a fresh build directory; a previously interrupted Windows build left
  // a stale reparse-point entry under `.next`.
  distDir: '.next-medmesh',
};
export default nextConfig;
