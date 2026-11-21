import { defineConfig } from "vite";

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          firebase: [
            "firebase/app",
            "firebase/app-check",
            "firebase/ai",
            "firebase/auth",
            "firebase/firestore",
            "firebase/functions",
            "firebase/remote-config",
          ],
          charts: ["ag-charts-community"],
          grid: ["ag-grid-community"],
        },
      },
    },
  },
});
