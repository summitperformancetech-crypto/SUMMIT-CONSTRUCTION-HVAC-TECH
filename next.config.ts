import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // pdfjs-dist's Node build starts a "fake worker" by importing
  // pdf.worker.mjs from beside its own file. Bundled into .next/server
  // chunks, that file is not there, so every parsePageSegments call failed
  // in a production build ("Setting up fake worker failed: Cannot find
  // module .../chunks/pdf.worker.mjs"), found in the 2026-12-27 live
  // scale-gate test. `next dev` was unaffected, which is why earlier runs
  // passed. Loading it from node_modules keeps the worker beside it.
  serverExternalPackages: ["pdfjs-dist"],
  // The worker is loaded by a computed path at run time, which file
  // tracing cannot see, so a deployment (Vercel) would ship pdf.js without
  // it and hit the same failure. Name it for every route that reads PDF
  // linework.
  outputFileTracingIncludes: {
    "/api/drawings/**": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
  },
};

export default nextConfig;
