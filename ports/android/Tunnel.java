package app.wz.clash;

import android.app.*;
import android.content.*;
import android.net.VpnService;
import android.os.ParcelFileDescriptor;
import java.io.IOException;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;

public final class Tunnel extends VpnService {
    static final class Request {
        final String config;
        final CompletableFuture<Boolean> result=new CompletableFuture<>();
        Request(String json){config=json;}
    }
    private static final AtomicReference<Request> pending=new AtomicReference<>();
    private static volatile Tunnel instance;
    private final ExecutorService executor=Executors.newSingleThreadExecutor();
    private volatile Core core;
    private ParcelFileDescriptor descriptor;
    private volatile boolean stopping;
    static boolean alive(){Tunnel t=instance;return t!=null&&!t.stopping&&t.core!=null&&t.core.alive();}
    static void launch(Context ctx,String config)throws Exception{
        Request req=new Request(config);
        if(!pending.compareAndSet(null,req))throw new IOException();
        try{
            ctx.startForegroundService(new Intent(ctx,Tunnel.class));
            if(!req.result.get(30,TimeUnit.SECONDS))throw new IOException();
        }catch(Exception error){halt();throw error;}
        finally{pending.compareAndSet(req,null);}
    }
    static void halt(){
        Request req=pending.getAndSet(null);
        if(req!=null)req.result.complete(false);
        Tunnel t=instance;if(t!=null)t.shutdown();
    }
    @Override public int onStartCommand(Intent intent,int flags,int id){
        if(intent==null||"stop".equals(intent.getAction())){halt();stopSelf();return START_NOT_STICKY;}
        Request req=pending.get();
        if(req==null){stopSelf();return START_NOT_STICKY;}
        if(instance==this&&!stopping)return START_NOT_STICKY;
        instance=this;stopping=false;
        NotificationManager manager=getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("vpn","WZ Clash 连接",NotificationManager.IMPORTANCE_LOW));
        int options=PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,Main.class),options);
        PendingIntent stop=PendingIntent.getService(this,1,new Intent(this,Tunnel.class).setAction("stop"),options);
        Notification notification=new Notification.Builder(this,"vpn").setContentTitle("WZ Clash")
            .setSmallIcon(R.drawable.wz).setContentText("VPN 服务运行中").setOngoing(true).setContentIntent(open)
            .addAction(new Notification.Action.Builder(null,"断开",stop).build()).build();
        startForeground(24,notification);
        executor.execute(()->{
            try{
                synchronized(this){
                    if(stopping||pending.get()!=req)throw new IOException();
                    descriptor=new Builder().setSession("WZ Clash").setMtu(1400)
                        .addAddress("172.19.0.1",30).addDnsServer("172.19.0.2")
                        .addRoute("0.0.0.0",0).addDisallowedApplication(getPackageName()).establish();
                    if(descriptor==null)throw new IOException();
                    core=new Core(this,"live");core.start(req.config,descriptor);
                }
                req.result.complete(!stopping);
                while(!stopping&&core!=null&&core.alive())Thread.sleep(900);
            }catch(Exception failed){req.result.complete(false);}
            finally{shutdown();}
        });
        return START_NOT_STICKY;
    }
    private synchronized void shutdown(){
        if(stopping)return;stopping=true;
        if(core!=null){core.close();core=null;}
        if(descriptor!=null){try{descriptor.close();}catch(IOException ignored){}descriptor=null;}
        if(instance==this)instance=null;
        stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();
    }
    @Override public void onRevoke(){shutdown();super.onRevoke();}
    @Override public void onDestroy(){shutdown();executor.shutdownNow();super.onDestroy();}
}
