// vPControl · TecnoViPi — Worker de Obras y Reformas Martín
// /api lo atiende el gestor (functions/api.js); el resto son los archivos de la carpeta public.
import { onRequest } from "../functions/api.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api") return onRequest({ request, env, waitUntil: (p) => ctx.waitUntil(p) });
    return env.ASSETS.fetch(request);
  },
};
