# Backend

Express + Prisma 7 + Luma (Ray 3.2 video, Uni-1 images).

## Setup

```bash
bun install
cp .env.example .env          # set DATABASE_URL, JWT_SECRET, LUMA_API_KEY
bun run db:migrate            # applies the new luma_generation migration
bun run db:generate
bun run dev
```

Get a key from https://platform.lumalabs.ai (sent as `Authorization: Bearer <key>` to `https://agents.lumalabs.ai/v1`).

## Generation flow

`POST /api/v1/video` stores an `AvatarVideo` (status `Pending`) and returns `202`. Then:

1. **Avatars referenced and no `startFrame`:** Luma image generation (Uni-1) uses the avatars' images as `image_ref` (max 9) to create a start frame.
2. **Ray 3.2 video generation** runs as text-to-video, or image-to-video if there is a start and/or end frame.
3. A background worker (every `POLL_INTERVAL_MS`) and `GET /video/:id` both poll Luma. On completion the MP4 is downloaded to `STORAGE_DIR/videos` (Luma URLs expire after 1h) and served from `/media/videos/<id>.mp4`; status becomes `Done` or `Error` (with `failureReason`).

Width/height map to the nearest supported Luma aspect ratio and a resolution tier (360p/540p/720p/1080p, by short side). Duration is 5 or 10 seconds.

## API (all except signup/signin/models need `Authorization: Bearer <token>`)

| Method | Path | Body / notes |
|---|---|---|
| POST | `/api/v1/signup` | `{username, password}` |
| POST | `/api/v1/signin` | returns `{token}` |
| GET | `/api/v1/me` | profile + counts |
| POST | `/api/v1/avatar` | `{name, images: [url,...]}` (public image URLs) |
| GET | `/api/v1/avatars`, `/api/v1/avatar/:id` | |
| POST | `/api/v1/video` | `{prompt, avatarIds?, startFrame?, endFrame?, duration?: 5\|10, width?, height?}` |
| GET | `/api/v1/video/:id` | poll until `status` is `Done`/`Error` |
| GET | `/api/v1/videos?limit&offset` | |
| GET | `/api/v1/models` | available options |

## Notes

- Single-instance design (in-memory lock + polling worker). For multiple instances, move to a real queue or `SELECT ... FOR UPDATE SKIP LOCKED`.
- Image URLs given to Luma must be publicly reachable.
- Fixed from the original: `express.json()` was missing, so signup/signin could never read the body.
