import type { NextConfig } from "next";
const config: NextConfig = {
  reactStrictMode: true,
  outputFileTracingIncludes: {
    "/api/team-schedule": [
      "./public/branding/curlstreamer-logo.png",
      "./public/branding/team-benning-match-card.png",
      "./public/fonts/*.ttf",
    ],
  },
};
export default config;
