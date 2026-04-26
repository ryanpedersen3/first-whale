const path = require("path");
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(path.join(__dirname, "../.."));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@first-whale/shared"]
};

module.exports = nextConfig;
