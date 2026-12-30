package com.bplus.share;
import android.app.*;import android.content.*;import android.net.Uri;import android.widget.*;import org.json.*;import java.io.*;
public final class Attachments{
 public static String state(Activity a,JSONObject m){String raw=m.optString("uri");if(raw.isEmpty())return "reference";try(android.content.res.AssetFileDescriptor f=a.getContentResolver().openAssetFileDescriptor(Uri.parse(raw),"r")){return f==null?"missing":"ok";}catch(SecurityException e){return "permission";}catch(FileNotFoundException e){return "missing";}catch(Exception e){return "provider";}}
 public static String explanation(Activity a,String state){return a.getString(state.equals("reference")?R.string.attach_no_reference:state.equals("permission")?R.string.attach_permission:state.equals("missing")?R.string.attach_missing:R.string.attach_provider);}
 public static void locate(Activity a,JSONObject m,int request){
  // 1.0.42: when the file is here, "locate" must show where it is instead of asking him to pick a copy.
  if(state(a,m).equals("ok")){folder(a,m);return;}
  new AppDialog(a).setTitle(R.string.locate_file).setMessage(explanation(a,state(a,m))+"\n\n"+a.getString(R.string.locate_choose_new)+"\n"+a.getString(R.string.locate_safe_note)).setNegativeButton(R.string.cancel,null).setPositiveButton(R.string.locate_file,(d,n)->{
   Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT);i.setType("*/*");i.addCategory(Intent.CATEGORY_OPENABLE);i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION|Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
   // open the picker in the folder the file was saved to, never in Recents
   Uri start=folderUri(a,m);if(start!=null){try{i.putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI,start);}catch(Throwable ignored){}}
   a.startActivityForResult(i,request);}).show();
 }
 public static boolean readable(Activity a,Uri uri){try(android.content.res.AssetFileDescriptor f=a.getContentResolver().openAssetFileDescriptor(uri,"r")){return f!=null;}catch(Exception e){return false;}}
 public static Uri folderUri(Activity a,JSONObject m){
  Uri u=FileCards.uri(m);
  try{if(u!=null&&android.provider.DocumentsContract.isDocumentUri(a,u)){String id=android.provider.DocumentsContract.getDocumentId(u);int slash=id.lastIndexOf('/');if(slash>id.indexOf(':'))return android.provider.DocumentsContract.buildDocumentUri(u.getAuthority(),id.substring(0,slash));}}catch(Exception ignored){}
  try{
   String sub=null;
   if(u!=null&&a.getPackageName().concat(".files").equals(u.getAuthority())){java.util.List<String> seg=u.getPathSegments();if(!seg.isEmpty()&&"voice".equals(seg.get(0)))return null;if(seg.size()>=3&&"received".equals(seg.get(0)))sub=seg.get(1);}
   if(sub==null){String n=m.optString("name");if(n.isEmpty())return null;sub=Save.folder(n);}
   return android.provider.DocumentsContract.buildDocumentUri("com.android.externalstorage.documents","primary:"+android.os.Environment.DIRECTORY_DOWNLOADS+"/B+ Share/"+sub);
  }catch(Exception e){return null;}
 }
 public static void folder(Activity a,JSONObject m){
  // 1.0.42: open the real folder the received file lives in, in the system Files app
  Uri dir=folderUri(a,m);
  if(dir!=null){try{a.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(dir,"vnd.android.document/directory").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));return;}catch(Exception ignored){}}
  Toast.makeText(a,R.string.folder_fallback,Toast.LENGTH_LONG).show();
  try{a.startActivity(new Intent(android.app.DownloadManager.ACTION_VIEW_DOWNLOADS));}catch(Exception e){Toast.makeText(a,R.string.no_file_app,Toast.LENGTH_LONG).show();}
 }
 public static void snapshot(){synchronized(Store.class){if(Store.get("schemaVersion","").equals("111"))return;try{JSONObject copy=new JSONObject();copy.put("peers",Store.peers());copy.put("library",new JSONArray(Store.get("library","[]")));JSONObject threads=new JSONObject();JSONArray peers=Store.peers();for(int i=0;i<peers.length();i++){String id=peers.getJSONObject(i).getString("id");threads.put(id,Store.thread(id));}copy.put("threads",threads);Store.set("pre111ReferenceSnapshot",copy.toString());Store.set("schemaVersion","111");}catch(Exception ignored){}}}
}
