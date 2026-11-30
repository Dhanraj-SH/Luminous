import "dotenv/config";

function required(name: string, value: string | undefined): string {
    if (!value) throw new Error(`Missing required env var: ${name}`);
    return value;
}

export const config = {
    port: Number(process.env.PORT ?? 3000),
    // `JWT_SECERT` (sic) is kept for backwards compatibility with the existing .env
    jwtSecret: required("JWT_SECRET (or JWT_SECERT)", process.env.JWT_SECRET ?? process.env.JWT_SECERT),
    luma: {
        apiKey: required("LUMA_API_KEY", process.env.LUMA_API_KEY ?? process.env.LUMA_AGENTS_API_KEY),
        baseUrl: process.env.LUMA_BASE_URL ?? "https://agents.lumalabs.ai/v1",
        imageModel: (process.env.LUMA_IMAGE_MODEL ?? "uni-1") as "uni-1" | "uni-1-max",
    },
    // Public URL of this backend, used to build links to stored videos
    publicBaseUrl: process.env.PUBLIC_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`,
    storageDir: process.env.STORAGE_DIR ?? "./storage",
    pollIntervalMs: Number(process.env.POLL_INTERVAL_MS ?? 5000),
};
