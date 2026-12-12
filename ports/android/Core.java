package app.wz.clash;

import android.content.Context;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.LinkProperties;
import android.os.ParcelFileDescriptor;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.json.*;

final class Core implements AutoCloseable {
    private final File home, config;
    private final Context app;
    private final String binary;
    private Process child;

    Core(Context context, String name) {
        app=context.getApplicationContext();
        home=new File(app.getNoBackupFilesDir(),name);
        config=new File(home,"runtime.json");
        binary=app.getApplicationInfo().nativeLibraryDir+"/libmihomo.so";
    }
    static long copy(InputStream in,OutputStream out,int limit) throws IOException {
        byte[] block=new byte[32768]; int n,total=0;
        while ((n=in.read(block))!=-1) {
            total+=n;
            if(total>limit)throw new IOException("size");
            out.write(block,0,n);
        }
        return total;
    }
    private void prepare(String json,boolean vpn) throws Exception {
        if (!home.isDirectory()&&!home.mkdirs())throw new IOException();
        JSONObject cfg=new JSONObject(json);
        if (cfg.optBoolean("allow-lan",true)||!cfg.getString("external-controller").matches("127\\.0\\.0\\.1:[0-9]{4,5}")||cfg.getString("secret").length()!=64)throw new IOException();
        JSONObject dns=cfg.optJSONObject("dns");
        if(dns!=null){
            for(String k:new String[]{"nameserver","proxy-server-nameserver","direct-nameserver"}){
                JSONArray list=dns.optJSONArray(k);
                if(list==null||list.length()!=1||!"system".equals(list.optString(0)))continue;
                JSONArray servers=new JSONArray();
                ConnectivityManager cm=app.getSystemService(ConnectivityManager.class);
                for(Network net:cm.getAllNetworks()){
                    NetworkCapabilities caps=cm.getNetworkCapabilities(net);
                    LinkProperties lp=cm.getLinkProperties(net);
                    if(lp==null||caps==null||!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)||!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))continue;
                    for(java.net.InetAddress ip:lp.getDnsServers())servers.put(ip.getHostAddress());
                    if(servers.length()>0)break;
                }
                if(servers.length()==0)throw new IOException("dns");
                dns.put(k,servers);
            }
        }
        JSONObject tun=cfg.getJSONObject("tun");
        tun.put("enable",vpn);
        if(vpn)tun.put("file-descriptor",3);
        for(String name:new String[]{"geoip.dat","geosite.dat","Country.mmdb","ASN.mmdb"}){
            File f=new File(home,name);
            if(f.exists())continue;
            File tmp=new File(home,name+".tmp");
            try(InputStream in=app.getAssets().open("geo/"+name);OutputStream out=new FileOutputStream(tmp)){
                copy(in,out,64<<20);
            }
            if(!tmp.renameTo(f))throw new IOException();
        }
        // Android JSON escapes every slash. Mihomo parses with a YAML reader
        // which rejects this optional JSON escape inside double-quoted URLs.
        Files.write(config.toPath(),cfg.toString().replace("\\/","/").getBytes(StandardCharsets.UTF_8));
    }
    private Process execute(String... command) throws IOException {
        ProcessBuilder builder=new ProcessBuilder(command).directory(home);
        builder.environment().put("SSL_CERT_DIR","/system/etc/security/cacerts:/apex/com.android.conscrypt/cacerts");
        return builder.redirectOutput(new File("/dev/null")).redirectErrorStream(true).start();
    }
    synchronized void validate(String text)throws Exception{
        try {
            prepare(text,false);
            child=execute(binary,"-t","-d",home.getPath(),"-f",config.getPath());
            if(!child.waitFor(25,TimeUnit.SECONDS)||child.exitValue()!=0)throw new IOException("validation");
        } finally { close(); }
    }
    synchronized void start(String text,ParcelFileDescriptor tun)throws Exception{
        close();
        try{
            prepare(text,tun!=null);
            String channel=tun==null?"-":"wz-"+UUID.randomUUID();
            try(LocalServerSocket server=tun==null?null:new LocalServerSocket(channel)){
                child=execute(app.getApplicationInfo().nativeLibraryDir+"/libwzlaunch.so",channel,binary,home.getPath(),config.getPath());
                if(server!=null){
                    android.system.Os.setsockoptTimeval(server.getFileDescriptor(),android.system.OsConstants.SOL_SOCKET,
                        android.system.OsConstants.SO_RCVTIMEO,android.system.StructTimeval.fromMillis(5000));
                    try(LocalSocket peer=server.accept()){
                        if(peer.getPeerCredentials().getUid()!=android.os.Process.myUid())throw new IOException();
                        peer.setFileDescriptorsForSend(new FileDescriptor[]{tun.getFileDescriptor()});
                        peer.getOutputStream().write(1);
                    }
                }
            }
            if(child.waitFor(160,TimeUnit.MILLISECONDS))throw new IOException("process "+child.exitValue());
        } catch(Exception error){close();throw error;}
    }
    synchronized boolean alive(){return child!=null&&child.isAlive();}
    @Override public synchronized void close(){
        if(child!=null){
            child.destroy();
            try{if(!child.waitFor(1200,TimeUnit.MILLISECONDS))child.destroyForcibly().waitFor(2,TimeUnit.SECONDS);}
            catch(InterruptedException interrupted){child.destroyForcibly();Thread.currentThread().interrupt();}
            child=null;
        }
        config.delete();
    }
}
