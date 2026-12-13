/** @type {import('next').NextConfig} */
export default {
  reactStrictMode: true,
  devIndicators: false,
  // The business pitch slides, at /pdf.
  rewrites: async () => [{ source: "/pdf", destination: "/pitch.html" }],
};
