package com.voxora.mobile;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.*;
import android.webkit.*;
import java.util.*;
import org.json.JSONObject;

public final class MainActivity extends Activity {
 static final String ORIGIN="https://voxora-zghs.onrender.com";
 WebView web;
 WebMessagePort channel;
 PermissionRequest pending;
 String id, requesting;
 boolean visible;
 static boolean trusted(Uri u) {
  return u!=null && "https".equals(u.getScheme()) && "voxora-zghs.onrender.com".equals(u.getEncodedAuthority());
 }
 @Override public void onCreate(Bundle state) {
  super.onCreate(state);
  // Constrain the actual browser viewport, including fixed overlays and dialogs.
  // WebView padding alone does not move the HTML viewport on edge-to-edge devices.
  if(Build.VERSION.SDK_INT>=30)getWindow().setDecorFitsSystemWindows(false);
  getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
  android.widget.FrameLayout frame=new android.widget.FrameLayout(this);
  frame.setBackgroundColor(0xff10131a);
  web=new WebView(this);
  frame.addView(web,new android.widget.FrameLayout.LayoutParams(-1,-1));
  frame.setOnApplyWindowInsetsListener((view,insets)->{
   if(Build.VERSION.SDK_INT>=30){
    android.graphics.Insets safe=insets.getInsets(android.view.WindowInsets.Type.systemBars()
      | android.view.WindowInsets.Type.displayCutout() | android.view.WindowInsets.Type.ime());
    view.setPadding(safe.left,safe.top,safe.right,safe.bottom);
    return android.view.WindowInsets.CONSUMED;
   }
   return view.onApplyWindowInsets(insets);
  });
  setContentView(frame);
  frame.requestApplyInsets();
  WebSettings prefs=web.getSettings();
  prefs.setUserAgentString(prefs.getUserAgentString()+" VoxoraAndroid/1.6.3");
  prefs.setJavaScriptEnabled(true);
  prefs.setDomStorageEnabled(true);
  prefs.setAllowFileAccess(false);
  prefs.setAllowContentAccess(false);
  prefs.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
  web.setWebViewClient(new WebViewClient(){
   public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
    Uri url=r.getUrl();
    if(!trusted(url)||!"GET".equals(r.getMethod()))return null;
    String path=url.getEncodedPath();
    if("/".equals(path))path="/index.html";
    if(!Arrays.asList("/index.html","/app.js","/share-source.js","/stream-performance.js",
      "/social-interface.js","/style.css","/social-interface.css").contains(path))return null;
    String mime=path.endsWith(".html")?"text/html":path.endsWith(".css")?"text/css":"text/javascript";
    Map<String,String> headers=new HashMap<>();
    headers.put("Cache-Control","no-store");
    headers.put("X-Content-Type-Options","nosniff");
    headers.put("Permissions-Policy","microphone=(self), camera=(self), display-capture=(self)");
    headers.put("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
    try {
     return new WebResourceResponse(mime,"UTF-8",200,"OK",headers,getAssets().open(path.substring(1)));
    }catch(java.io.IOException e){return new WebResourceResponse("text/plain","UTF-8",404,"Missing asset",headers,null);}
   }
   public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return !trusted(r.getUrl());}
   public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon){reset();}
   public void onPageFinished(WebView v,String url){
    if(channel!=null||!(ORIGIN+"/").equals(url)||!trusted(Uri.parse(url))||!url.equals(v.getUrl()))return;
    WebMessagePort[] ports=v.createWebMessageChannel();
    final WebMessagePort session=ports[0];channel=session;
    channel.setWebMessageCallback(new WebMessagePort.WebMessageCallback(){
     public void onMessage(WebMessagePort from,WebMessage m){
      if(session!=channel)return;
      try { handle(new JSONObject(m.getData())); } catch(Exception e){end();}
     }
    });
    v.postWebMessage(new WebMessage("voxora.android.capture.v1",new WebMessagePort[]{ports[1]}),Uri.parse(ORIGIN));
   }
  });
  web.setWebChromeClient(new WebChromeClient(){
   public void onPermissionRequest(PermissionRequest r){
    if(!visible||!trusted(r.getOrigin())||pending!=null){r.deny();return;}
    List<String> perms=new ArrayList<>();
    for(String key:r.getResources()){
     if(key.equals(PermissionRequest.RESOURCE_VIDEO_CAPTURE))perms.add(android.Manifest.permission.CAMERA);
     else if(key.equals(PermissionRequest.RESOURCE_AUDIO_CAPTURE))perms.add(android.Manifest.permission.RECORD_AUDIO);
     else {r.deny();return;}
    }
    pending=r;
    requestPermissions(perms.toArray(new String[0]),17);
   }
   public void onPermissionRequestCanceled(PermissionRequest r){if(pending==r)pending=null;}
  });
  web.loadUrl(ORIGIN+"/");
 }
 public void onRequestPermissionsResult(int code,String[] names,int[] grants){
  if(code!=17||pending==null)return;
  PermissionRequest r=pending;pending=null;
  if(grants.length==0||!trusted(r.getOrigin())){r.deny();return;}
  for(int g:grants)if(g!=PackageManager.PERMISSION_GRANTED){r.deny();return;}
  r.grant(r.getResources());
 }
 void handle(JSONObject msg)throws Exception{
  String token=UUID.fromString(msg.getString("id")).toString(), type=msg.getString("type");
  if(type.equals("request")){
   if(!visible||id!=null||requesting!=null){send(token,"stop","");return;}
   id=requesting=token;
   startActivityForResult(getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(),21);
  }else if(token.equals(id)){
   if(type.equals("stop"))end();
   if(type.equals("answer")&&Capture.current!=null)Capture.current.answer(token,msg.getString("sdp"));
  }
 }
 public void onActivityResult(int code,int result,Intent data){
  super.onActivityResult(code,result,data);
  if(code!=21)return;
  String token=requesting;requesting=null;
  if(token==null||!token.equals(id))return;
  if(result!=RESULT_OK||data==null){end();return;}
  Capture.owner=this;
  try {startForegroundService(new Intent(this,Capture.class).putExtra("token",token).putExtra("consent",data));}
  catch(RuntimeException e){end();}
 }
 void send(String token,String type,String sdp){
  if(channel!=null)channel.postMessage(new WebMessage("{\"id\":"+JSONObject.quote(token)+",\"type\":"+JSONObject.quote(type)+",\"sdp\":"+JSONObject.quote(sdp)+"}"));
 }
 void end(){
  String old=id;id=null;
  if(old!=null)send(old,"stop","");
  if(Capture.owner==this){Capture.owner=null;stopService(new Intent(this,Capture.class));}
 }
 void reset(){end();if(channel!=null){channel.close();channel=null;}if(pending!=null){pending.deny();pending=null;}}
 protected void onResume(){super.onResume();visible=true;}
 protected void onPause(){visible=false;super.onPause();}
 protected void onDestroy(){reset();web.destroy();super.onDestroy();}
}
