package com.bplus.share;
import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** 1.0.49 (Basem): find a paired device again by its token when its stored
    address is dead - the address changed, or multicast does not cross a
    hotspot, so mDNS never arrives. A peer answers /ping only for its own
    token, so an answer proves the pairing: nothing else can be adopted here,
    and no pairing is ever created or changed. */
public final class LanSweep {
    private LanSweep(){}

    /** Sweeps this device's /24 for one paired peer. Returns its address or null. */
    public static String find(Context c,JSONObject peer){
        if(peer==null)return null;
        final String token=peer.optString("token");
        if(token.isEmpty())return null;
        String self=Net.localIp(c);
        if(self==null)return null;
        int dot=self.lastIndexOf('.');
        if(dot<0)return null;
        final String prefix=self.substring(0,dot+1);
        final AtomicReference<String> found=new AtomicReference<>();
        ExecutorService pool=Executors.newFixedThreadPool(24);
        List<Future<?>> jobs=new ArrayList<>();
        try{
            for(int i=1;i<255;i++){
                final String ip=prefix+i;
                if(ip.equals(self))continue;
                jobs.add(pool.submit(()->{
                    if(found.get()!=null)return;
                    try{ if(Net.probe(ip,Store.PORT,token,350,900))found.compareAndSet(null,ip); }catch(Exception ignored){}
                }));
            }
            for(Future<?> f:jobs){try{f.get(2,TimeUnit.SECONDS);}catch(Exception ignored){}}
        }catch(Exception ignored){
        }finally{
            pool.shutdownNow();
        }
        return found.get();
    }

    /** Sweeps for every paired device whose stored address does not answer. */
    public static void repair(Context c){
        JSONArray peers;
        try{ peers=Store.peers(); }catch(Exception e){ return; }
        for(int i=0;i<peers.length();i++){
            JSONObject p=peers.optJSONObject(i);
            if(p==null||p.optBoolean("unpaired"))continue;
            final String id=p.optString("id"),token=p.optString("token"),ip=p.optString("ip");
            if(id.isEmpty()||token.isEmpty())continue;
            if(!ip.isEmpty()&&Net.probe(ip,Store.PORT,token,350,900))continue;   // still there
            final JSONObject peer=p;
            new Thread(()->{
                try{
                    String hit=find(c,peer);
                    if(hit!=null)Store.adoptDrift(id,token,hit);
                }catch(Exception ignored){}
            },"lan-sweep").start();
        }
    }
}
