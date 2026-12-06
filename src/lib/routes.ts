export const routePaths = {home:"/",explore:"/explore",align:"/alignment"} as const;
export type Route=keyof typeof routePaths;
export function routeAt(path:string):Route {
  return path===routePaths.explore?"explore":path===routePaths.align?"align":"home";
}
