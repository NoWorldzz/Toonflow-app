/** OpenAPI 文档生成器
 * Halo Drama API Documentation
 */

export interface ApiRoute {
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  path: string;
  summary: string;
  description?: string;
  tags?: string[];
  auth?: boolean;
}

export function generateOpenAPIDoc(info: { title: string; version: string }) {
  return {
    openapi: "3.0.3",
    info,
    servers: [{ url: "/api" }],
    paths: {},
    components: {
      securitySchemes: {
        BearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" }
      }
    }
  };
}

export function addRouteToDoc(doc: any, route: ApiRoute): void {
  const key = route.path;
  if (!doc.paths[key]) doc.paths[key] = {};
  doc.paths[key][route.method.toLowerCase()] = {
    summary: route.summary,
    tags: route.tags,
    security: route.auth ? [{ BearerAuth: [] }] : []
  };
}

export default { generateOpenAPIDoc, addRouteToDoc };
