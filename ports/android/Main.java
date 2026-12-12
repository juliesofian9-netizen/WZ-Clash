package app.wz.clash;

import android.app.Activity;
import android.content.*;
import android.net.Uri;
import android.net.VpnService;
import android.os.Bundle;
import android.security.keystore.*;
import android.util.AtomicFile;
import android.view.*;
import android.webkit.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.*;
import java.util.concurrent.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

public final class Main extends Activity {
    private static final String ORIGIN="https://appassets.androidplatform.net/";
    private static final Set<String> links=new HashSet<>(Arrays.asList(
        "https://sub.wanzhao.top/","https://cliproxy.com/zh/sign-in/",
        "https://cliproxy.com/zh/pricing/static-isp/","https://help.cliproxy.com/zh/static/used"));
    private final ExecutorService io=Executors.newFixedThreadPool(10);
    private final Core[] preview=new Core[1];
    private volatile CompletableFuture<Boolean> consent;
    private WebView web;
    private String launchUrl;
    private boolean ready;

    @Override public void onCreate(Bundle saved){
        super.onCreate(saved);
        if((getApplicationInfo().flags&android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)==0)
            getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE,WindowManager.LayoutParams.FLAG_SECURE);
        if(android.os.Build.VERSION.SDK_INT>=35)getWindow().setDecorFitsSystemWindows(false);
        preview[0]=new Core(this,"check");
        launchUrl=getIntent().getDataString();
        web=new WebView(this);
        if(android.os.Build.VERSION.SDK_INT>=35)web.setOnApplyWindowInsetsListener((v,insets)->{
            android.graphics.Insets i=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
            v.setPadding(i.left,i.top,i.right,i.bottom);return WindowInsets.CONSUMED;
        });
        WebSettings settings=web.getSettings();
        settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);settings.setJavaScriptEnabled(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest r){return true;}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
                String url=request.getUrl().toString();
                if(url.matches("https://appassets\\.androidplatform\\.net/(index\\.html|wz\\.js|wz\\.css)")){
                    String file=url.substring(ORIGIN.length());
                    try{return new WebResourceResponse(file.endsWith(".js")?"application/javascript":file.endsWith(".css")?"text/css":"text/html","utf-8",getAssets().open("www/"+file));}
                    catch(IOException ignored){}
                }
                return new WebResourceResponse("text/plain","utf-8",null);
            }
        });
        web.addJavascriptInterface(new Bridge(),"WZNative");
        web.loadUrl(ORIGIN+"index.html");setContentView(web);
    }
    @Override public void onNewIntent(Intent intent){
        super.onNewIntent(intent);
        String url=intent.getDataString();
        if(url!=null&&url.startsWith("wzclash://")&&url.length()<=8192){
            if(ready)web.evaluateJavascript("window.wzLink("+JSONObject.quote(url)+")",null);
            else launchUrl=url;
        }
    }
    @Override public void onBackPressed(){web.evaluateJavascript("window.wzBack?.()",v->{if(!"true".equals(v))moveTaskToBack(true);});}
    @Override public void onDestroy(){
        if(consent!=null)consent.complete(false);
        io.shutdownNow();preview[0].close();web.removeJavascriptInterface("WZNative");web.destroy();super.onDestroy();
    }
    @Override protected void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(request==24&&consent!=null)consent.complete(result==RESULT_OK);
    }
    private boolean authorize() throws Exception {
        CompletableFuture<Boolean> grant=new CompletableFuture<>();consent=grant;
        runOnUiThread(()->{
            try{
                Intent intent=VpnService.prepare(this);
                if(intent==null)grant.complete(true);else startActivityForResult(intent,24);
            }catch(Exception e){grant.complete(false);}
        });
        try{return grant.get(65,TimeUnit.SECONDS);}finally{consent=null;}
    }
    private synchronized String vault(String text)throws Exception{
        AtomicFile file=new AtomicFile(new File(getNoBackupFilesDir(),"settings.vault"));
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);
        final String alias="wz-clash-v1";
        if(!store.containsAlias(alias)){
            if(file.getBaseFile().exists())throw new IOException();
            KeyGenerator generator=KeyGenerator.getInstance("AES","AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            generator.generateKey();
        }
        SecretKey key=(SecretKey)store.getKey(alias,null);
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        if(text==null){
            if(!file.getBaseFile().exists())return "";
            byte[] bytes=file.readFully();
            cipher.init(Cipher.DECRYPT_MODE,key,new GCMParameterSpec(128,bytes,0,12));
            return new String(cipher.doFinal(bytes,12,bytes.length-12),StandardCharsets.UTF_8);
        }
        cipher.init(Cipher.ENCRYPT_MODE,key);
        byte[] encrypted=cipher.doFinal(text.getBytes(StandardCharsets.UTF_8));
        FileOutputStream out=file.startWrite();
        try{out.write(cipher.getIV());out.write(encrypted);file.finishWrite(out);}
        catch(Exception failure){file.failWrite(out);throw failure;}
        return "";
    }
    private JSONObject http(JSONObject args)throws Exception{
        URL url=new URL(args.getString("url"));
        int port=args.optInt("proxy");
        Proxy proxy=port>0?new Proxy(Proxy.Type.HTTP,new InetSocketAddress("127.0.0.1",port)):Proxy.NO_PROXY;
        for(int count=0;count<=4;count++){
            if(!Arrays.asList("https","http").contains(url.getProtocol())||url.getUserInfo()!=null)throw new IOException();
            HttpURLConnection c=(HttpURLConnection)url.openConnection(proxy);
            try{
                boolean local=args.optBoolean("local");
                c.setConnectTimeout(local?1300:12000);c.setReadTimeout(local?8000:16000);
                c.setUseCaches(false);c.setInstanceFollowRedirects(false);
                c.setRequestMethod(args.optString("method","GET"));
                JSONObject headers=args.optJSONObject("headers");
                if(headers!=null)for(Iterator<String> it=headers.keys();it.hasNext();){
                    String k=it.next();if(!"Content-Length".equalsIgnoreCase(k))c.setRequestProperty(k,headers.getString(k));
                }
                if(args.has("body")){
                    c.setDoOutput(true);
                    try(OutputStream stream=c.getOutputStream()){stream.write(args.getString("body").getBytes(StandardCharsets.UTF_8));}
                }
                int code=c.getResponseCode();
                if(args.optBoolean("redirect")&&code>=300&&code<400&&c.getHeaderField("Location")!=null){
                    URL next=new URL(url,c.getHeaderField("Location"));
                    if("https".equals(url.getProtocol())&&!"https".equals(next.getProtocol()))throw new IOException();
                    url=next;continue;
                }
                JSONObject result=new JSONObject(),resHeaders=new JSONObject();
                for(String k:new String[]{"subscription-userinfo","content-disposition","profile-update-interval"})
                    if(c.getHeaderField(k)!=null)resHeaders.put(k,c.getHeaderField(k));
                ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                if(code>=200&&code<300)try(InputStream stream=c.getInputStream()){Core.copy(stream,bytes,Math.min(12<<20,args.optInt("limit",12<<20)));}
                String body=bytes.toString("UTF-8");
                if(args.optBoolean("redirect")&&code>=200&&code<300){
                    Process convert=new ProcessBuilder(getApplicationInfo().nativeLibraryDir+"/libnormalize.so")
                        .redirectError(new File("/dev/null")).start();
                    try{
                        try(OutputStream input=convert.getOutputStream()){bytes.writeTo(input);}
                        bytes.reset();
                        try(InputStream output=convert.getInputStream()){Core.copy(output,bytes,12<<20);}
                        if(!convert.waitFor(6,TimeUnit.SECONDS)||convert.exitValue()!=0)throw new IOException();
                        body=bytes.toString("UTF-8");
                    }finally{convert.destroy();}
                }
                return result.put("status",code).put("headers",resHeaders).put("text",body);
            } finally{c.disconnect();}
        }
        throw new IOException();
    }
    public final class Bridge {
        @JavascriptInterface public String platform(){return "android";}
        @JavascriptInterface public void post(String payload){
            if(payload.length()>64*1024*1024||io.isShutdown())return;
            io.execute(()->{
                JSONObject reply=new JSONObject();
                try{
                    JSONObject msg=new JSONObject(payload),args=msg.getJSONObject("args");
                    reply.put("id",msg.getString("id"));
                    String action=msg.getString("action");Object result=true;
                    try{
                        switch(action){
                            case "load":result=vault(null);break;
                            case "save":vault(args.getString("text"));break;
                            case "http":result=http(args);break;
                            case "status":result=Tunnel.alive();break;
                            case "ports":{
                                InetAddress loopback=InetAddress.getByName("127.0.0.1");
                                int requested=args.optInt("port");
                                if(requested<1024||requested>65500)requested=0;
                                ServerSocket first;
                                try{first=new ServerSocket(requested,1,loopback);}
                                catch(BindException inUse){first=new ServerSocket(0,1,loopback);}
                                try(ServerSocket proxy=first;ServerSocket controller=new ServerSocket(0,1,loopback)){
                                    result=new JSONObject().put("port",proxy.getLocalPort()).put("controllerPort",controller.getLocalPort());
                                }
                                break;
                            }
                            case "ready":ready=true;result=launchUrl;launchUrl=null;break;
                            case "validate":new Core(Main.this,"validate").validate(args.getString("config"));break;
                            case "start":
                                if(args.getBoolean("preview"))preview[0].start(args.getString("config"),null);
                                else if(authorize())Tunnel.launch(Main.this,args.getString("config"));
                                else reply.put("error","未获 VPN 授权，已取消连接");
                                break;
                            case "cancel":if(consent!=null)consent.complete(false);preview[0].close();Tunnel.halt();break;
                            case "stop":if(args.optBoolean("preview"))preview[0].close();else Tunnel.halt();break;
                            case "open":
                                String url=args.getString("url");
                                if(!links.contains(url))throw new IOException();
                                startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(url)));break;
                            default:throw new IOException();
                        }
                        reply.put("data",result);
                    }catch(Exception e){
                        if((getApplicationInfo().flags&android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)!=0){
                            for(StackTraceElement frame:e.getStackTrace())if(frame.getClassName().startsWith("app.wz.clash.")){
                                android.util.Log.e("WZ-QA",action+" "+e.getClass().getSimpleName()+" "+frame);break;
                            }
                        }
                        reply.put("error",action.equals("validate")?"Mihomo 校验未通过，已保留原配置":action.equals("http")?"请求失败，请检查网络与地址":action.equals("start")?"内核启动失败，请检查订阅、VPN 权限和设备兼容性":"系统操作未完成，请重试");
                    }
                    runOnUiThread(()->{if(!isDestroyed())web.evaluateJavascript("window.wzReply("+JSONObject.quote(reply.toString())+")",null);});
                }catch(JSONException ignored){}
            });
        }
    }
}
