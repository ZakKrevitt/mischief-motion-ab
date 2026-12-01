/** Starts the local A/B server: npm run dev, then open the printed address. */
import { createApp } from "./server.ts";

const port = Number(process.env.PORT ?? 5174);
const { server } = createApp();
server.listen(port, "127.0.0.1", () => {
  console.log(`mischief-motion-ab: product page http://localhost:${port}  results http://localhost:${port}/results.html`);
});
