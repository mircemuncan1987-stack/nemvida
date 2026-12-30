import { getStore } from "@netlify/blobs";
import { obradi } from "../lib/brojac.mjs";

export default async (req, context) => obradi(req, context, getStore("preuzimanja"));

export const config = { path: "/api/preuzimanje" };
