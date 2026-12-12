export interface Profile {id:string;name:string;source:string;urlHost?:string;website?:string;intervalHours:number;usage:{upload?:number;download?:number;total?:number;expire?:number};nodes:number;groups:number;rules:number;providers:number;updatedAt:number;createdAt:number;error:string}
export interface Settings {port:number;mode:'rule'|'global'|'direct';tun:boolean;systemProxy:boolean;theme:'system'|'light'|'dark';autoUpdate:boolean;autoClean:boolean;startAtLogin:boolean;closeToTray:boolean;autoConnect?:boolean;autoRecover?:boolean;reconnectOnResume?:boolean;fontSize?:number;density?:'comfortable'|'compact';serviceMode?:'auto'|'direct'|'service';allowLan?:boolean}
export interface Chain {enabled:boolean;upstream:string;upstreamProvider?:string;routeAll:boolean;routeGroup?:string;hops?:Landing[];landing:{type:'http'|'socks5';server:string;port:number;username:string;password:string;tls:boolean}}
export interface Log {id:string;time:number;level:string;text:string}
export interface Connection {id:string;host:string;process:string;network:string;rule:string;chains:string[];upload:number;download:number;start:string;type?:string;sourceIP?:string;sourcePort?:string;destinationIP?:string;destinationPort?:string;processPath?:string;dnsMode?:string;rulePayload?:string}
export interface AppState {version:string;platform:string;profiles:Profile[];activeId:string|null;settings:Settings;chain:Chain;upstreams:{name:string;type:string;group:boolean}[];runtime:{phase:'stopped'|'starting'|'running'|'stopping';port:number;controllerPort:number;version:string;startedAt:number;systemProxy:boolean;proxyWarning?:string;restorePending?:boolean;network?:'unknown'|'checking'|'online'|'failed';networkCheckedAt?:number;networkDelay?:number;upload:number;download:number;upSpeed:number;downSpeed:number;memory:number;connections:Connection[]};logs:Log[];storage:{bytes:number;files:number};lastCleanup?:{bytes:number;files:number;time:number}}
export interface ProxyGroup {name:string;type:string;now:string;needsProviders?:boolean;nodes:{name:string;type:string;delay:number|null;alive:boolean}[];offline:boolean}
export interface Response<T=unknown> {ok:boolean;data?:T;error?:string;code?:string}
export type Landing=Chain['landing']&{id:string;name:string};
export interface Enhancement {mergedProfileIds:string[];merge:{enabled:boolean;yaml:string};script:{enabled:boolean;code:string};stages?:{name:string;type:'merge'|'script';code:string;enabled:boolean}[]}
export interface CustomRule {id:string;enabled:boolean;type:string;value:string;target:string;noResolve?:boolean}
export type RunAction=<T=unknown>(action:string,payload?:unknown,success?:string)=>Promise<T|undefined>;
export interface FallbackNode {name:string;provider?:string;type?:string}
export interface FallbackRoute {id:string;name:string;target:string;nodes:FallbackNode[];enabled:boolean}
export interface FallbackCatalog {targets:string[];nodes:FallbackNode[];providerCount:number;pendingProviders?:string[]}
export type ProductKind='static'|'residential'|'unlimited-port'|'unlimited-bandwidth'|'short-isp'|'custom';
export interface ProxyProduct {
  id:string;name:string;kind:ProductKind;localPort?:number;portNode?:string;routeTarget?:string;canRotate?:boolean;updatedAt:number;error:string;
  feed?:{host:string;interval:number;via:string;scheme:string};
  nodes:{name:string;type:string;authenticated:boolean}[];
}
export interface ExtendedState extends AppState {landings?:Landing[];activeLandingId?:string|null;favorites?:string[];customRules?:CustomRule[];enhancements?:Enhancement;dnsOverride?:{enabled:boolean;yaml:string};webdav?:{url:string;username:string;hasPassword:boolean;hasBackupPassword:boolean;autoBackup:boolean};stats?:{days:{date:string;upload:number;download:number}[];sessions:{id:string;name:string;startedAt:number;endedAt:number;upload:number;download:number}[];samples?:{time:number;upload:number;download:number}[]};configurationError?:string;fallbackRoutes?:FallbackRoute[];fallbackCatalog?:FallbackCatalog;primaryPolicy?:string;proxyProducts?:ProxyProduct[];reconnect?:{phase:'idle'|'waiting'|'recovering'|'blocked';attempt:number;retryAt:number}}
type RendererState=import('./workbenchTypes').Workspace;
declare global {interface Window {wz?:{state:()=>Promise<RendererState>;command:<T=unknown>(action:string,payload?:unknown)=>Promise<Response<T>>;subscribe:(cb:(state:RendererState)=>void)=>()=>void;onDeepLink:(cb:(url:string)=>void)=>()=>void}}}
