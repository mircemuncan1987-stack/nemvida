import { getStore } from "@netlify/blobs";
import { izvestaj } from "../lib/brojac.mjs";

export default async (req, context) => izvestaj(req, getStore({ name: "preuzimanja", consistency: "strong" }), context);

export const config = { path: "/api/brojac" };
