import { getStore } from "@netlify/blobs";
import { izvestaj } from "../lib/brojac.mjs";

export default async (req, context) => izvestaj(req, getStore("preuzimanja"), context);

export const config = { path: "/api/brojac" };
