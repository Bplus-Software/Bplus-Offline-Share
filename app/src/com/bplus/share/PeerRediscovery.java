package com.bplus.share;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.Looper;
import org.json.JSONObject;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayDeque;
import java.util.Enumeration;

/** 1.0.32: while the receiver runs, advertises this device and rediscovers PAIRED peers
    after a network change. A candidate address is adopted only after an authenticated
    /sync hello proves the peer token; unpaired devices are never touched here. */
public final class PeerRediscovery {
    private static PeerRediscovery active;
    public static synchronized void start(Context c){stop();active=new PeerRediscovery(c.getApplicationContext());active.begin();}
    public static synchronized void stop(){if(active!=null){active.end();active=null;}}

    private final Context c;private final Handler h=new Handler(Looper.getMainLooper());
    private NsdManager nsd;private NsdManager.RegistrationListener reg;private NsdManager.DiscoveryListener scan;
    private WifiManager.MulticastLock lock;private volatile boolean live;private String network="",selfName="";
    private int generation;private boolean resolving;private final ArrayDeque<NsdServiceInfo> queue=new ArrayDeque<>();
    private PeerRediscovery(Context c){this.c=c;}

    private void begin(){live=true;generation++;network=snapshot();selfName="Bplus-"+Store.get("deviceId","");h.post(loop);}
    private final Runnable loop=new Runnable(){public void run(){if(!live)return;maintain();h.postDelayed(this,45000);}};

    private long lastSweep;
    private void maintain(){
        String current=snapshot();
        if(!current.equals(network)){network=current;generation++;closeScan();closeReg();}
        if(Net.localIp(c)==null){closeScan();closeReg();return;}
        if(NearbyDiscovery.screenActive){closeReg();}else if(reg==null){registerNow();}
        if(scan==null)startScan();
        // 1.0.49: mDNS is not the only way back. When a paired device does not
        // answer at its stored address, look for its token on this /24.
        if(System.currentTimeMillis()-lastSweep>90000){lastSweep=System.currentTimeMillis();try{LanSweep.repair(c);}catch(Exception ignored){}}
    }

    private void registerNow(){
        try{if(nsd==null)nsd=(NsdManager)c.getSystemService(Context.NSD_SERVICE);
        reg=new NsdManager.RegistrationListener(){
            public void onServiceRegistered(NsdServiceInfo i){}
            public void onRegistrationFailed(NsdServiceInfo i,int e){h.postDelayed(()->{if(live){reg=null;maintain();}},5000);}
            public void onServiceUnregistered(NsdServiceInfo i){}
            public void onUnregistrationFailed(NsdServiceInfo i,int e){}};
        NsdServiceInfo ad=new NsdServiceInfo();ad.setServiceName(selfName);ad.setServiceType("_bplusshare._tcp.");ad.setPort(Store.PORT);
        nsd.registerService(ad,NsdManager.PROTOCOL_DNS_SD,reg);}catch(Exception e){reg=null;}
    }

    private void startScan(){
        final int gen=generation;
        try{if(nsd==null)nsd=(NsdManager)c.getSystemService(Context.NSD_SERVICE);
        if(lock==null){lock=((WifiManager)c.getApplicationContext().getSystemService(Context.WIFI_SERVICE)).createMulticastLock("bplus-rediscovery");lock.setReferenceCounted(false);}
        try{if(!lock.isHeld())lock.acquire();}catch(Exception ignored){}
        scan=new NsdManager.DiscoveryListener(){
            public void onDiscoveryStarted(String t){}
            public void onDiscoveryStopped(String t){h.post(()->{if(live&&gen==generation){scan=null;try{if(lock!=null&&lock.isHeld())lock.release();}catch(Exception ignored){}}});}
            public void onStartDiscoveryFailed(String t,int e){h.post(()->{if(live&&gen==generation)scan=null;});}
            public void onStopDiscoveryFailed(String t,int e){}
            public void onServiceLost(NsdServiceInfo i){}
            public void onServiceFound(NsdServiceInfo i){h.post(()->offer(i,gen));}};
        nsd.discoverServices("_bplusshare._tcp.",NsdManager.PROTOCOL_DNS_SD,scan);
        h.postDelayed(()->{if(live&&gen==generation&&scan!=null){try{nsd.stopServiceDiscovery(scan);}catch(Exception ignored){}}},8000);
        }catch(Exception e){scan=null;}
    }

    private void offer(NsdServiceInfo i,int gen){
        if(!live||gen!=generation)return;
        String name=i.getServiceName();if(name==null||!name.startsWith("Bplus-")||name.startsWith(selfName))return;
        String id=name.substring(6);int sp=id.indexOf(' ');if(sp>=0)id=id.substring(0,sp);
        try{if(Store.peerById(id)==null)return;}catch(Exception e){return;}
        if(queue.size()>=16)return;queue.add(i);drain(gen);
    }

    private void drain(int gen){
        if(!live||gen!=generation||resolving||queue.isEmpty())return;
        NsdServiceInfo i=queue.remove();resolving=true;
        try{nsd.resolveService(i,new NsdManager.ResolveListener(){
            public void onResolveFailed(NsdServiceInfo x,int e){h.post(()->{resolving=false;drain(gen);});}
            public void onServiceResolved(NsdServiceInfo r){h.post(()->{resolving=false;
                InetAddress a=r.getHost();if(a instanceof Inet4Address)verify(r.getServiceName(),a.getHostAddress());
                drain(gen);});}});}catch(Exception e){resolving=false;}
    }

    private void verify(String serviceName,String ip){
        if(ip==null)return;
        String id=serviceName.substring(6);int sp=id.indexOf(' ');if(sp>=0)id=id.substring(0,sp);
        final String peerId=id;final String candidate=ip;
        new Thread(()->{
            try{JSONObject peer=Store.peerById(peerId);
                if(peer==null||candidate.equals(peer.optString("ip")))return;
                JSONObject probe=new JSONObject();probe.put("id",peerId);probe.put("ip",candidate);probe.put("port",Store.PORT);probe.put("token",peer.getString("token"));
                LanSync.call(probe,new JSONObject().put("op","hello"));
                Store.adoptDrift(peerId,peer.getString("token"),candidate);
            }catch(Exception ignored){}
        }).start();
    }

    private void closeScan(){if(nsd!=null&&scan!=null)try{nsd.stopServiceDiscovery(scan);}catch(Exception ignored){}scan=null;queue.clear();resolving=false;try{if(lock!=null&&lock.isHeld())lock.release();}catch(Exception ignored){}}
    private void closeReg(){if(nsd!=null&&reg!=null)try{nsd.unregisterService(reg);}catch(Exception ignored){}reg=null;}
    private void end(){live=false;generation++;h.removeCallbacksAndMessages(null);closeScan();closeReg();}

    private String snapshot(){java.util.ArrayList<String> ips=new java.util.ArrayList<>();try{Enumeration<NetworkInterface> all=NetworkInterface.getNetworkInterfaces();while(all.hasMoreElements()){NetworkInterface i=all.nextElement();if(!i.isUp()||i.isLoopback())continue;Enumeration<InetAddress> addrs=i.getInetAddresses();while(addrs.hasMoreElements()){InetAddress a=addrs.nextElement();if(a instanceof Inet4Address&&!a.isLoopbackAddress()&&!a.isLinkLocalAddress())ips.add(i.getName()+"="+a.getHostAddress());}}}catch(Exception e){ips.add("unavailable");}java.util.Collections.sort(ips);return android.text.TextUtils.join(", ",ips);}
}
