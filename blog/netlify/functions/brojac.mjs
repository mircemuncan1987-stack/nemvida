import { getStore } from "@netlify/blobs";
import { izvestaj } from "../lib/brojac.mjs";

export default async (req) => izvestaj(req, getStore("preuzimanja"));

export const config = { path: "/api/brojac" };
