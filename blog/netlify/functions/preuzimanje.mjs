import { getStore } from "@netlify/blobs";
import { obradi } from "../lib/brojac.mjs";

export default async (req, context) => obradi(req, context, getStore({ name: "preuzimanja-2027", consistency: "strong" }));

export const config = { path: "/api/preuzimanje" };
