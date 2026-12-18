package com.voxora.mobile;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.media.projection.MediaProjection;
import android.os.*;
import android.util.DisplayMetrics;
import java.util.Collections;
import org.webrtc.*;

public final class Capture extends Service implements PeerConnection.Observer {
 static MainActivity owner;
 static Capture current;
 static boolean initialized;
 final Handler loop=new Handler(Looper.getMainLooper());
 String token;
 PeerConnectionFactory factory;
 PeerConnection peer;
 VideoSource source;
 VideoTrack video;
 SurfaceTextureHelper helper;
 EglBase egl;
 ScreenCapturerAndroid capturer;
 boolean offered;
 public IBinder onBind(Intent i){return null;}
 public int onStartCommand(Intent intent,int flags,int startId){
  if(intent==null||"stop".equals(intent.getAction())||current!=null){stopSelf();return START_NOT_STICKY;}
  token=intent.getStringExtra("token");
  if(owner==null||token==null||!token.equals(owner.id)){stopSelf();return START_NOT_STICKY;}
  current=this;
  try{
   NotificationManager nm=getSystemService(NotificationManager.class);
   nm.createNotificationChannel(new NotificationChannel("screen","Transmissão de tela",NotificationManager.IMPORTANCE_LOW));
   PendingIntent stop=PendingIntent.getService(this,1,new Intent(this,Capture.class).setAction("stop"),PendingIntent.FLAG_IMMUTABLE);
   Notification n=new Notification.Builder(this,"screen").setSmallIcon(android.R.drawable.ic_menu_view)
    .setContentTitle("Voxora • Compartilhando tela").setOngoing(true)
    .addAction(new Notification.Action.Builder(null,"Parar transmissão",stop).build()).build();
   startForeground(31,n,ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
   begin(intent.getParcelableExtra("consent"));
  }catch(RuntimeException e){stopSelf();}
  return START_NOT_STICKY;
 }
 void begin(Intent consent){
  if(!initialized){
   PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(getApplicationContext()).createInitializationOptions());
   initialized=true;
  }
  egl=EglBase.create();
  factory=PeerConnectionFactory.builder().setVideoEncoderFactory(new DefaultVideoEncoderFactory(egl.getEglBaseContext(),true,true)).createPeerConnectionFactory();
  PeerConnection.RTCConfiguration config=new PeerConnection.RTCConfiguration(Collections.emptyList());
  config.sdpSemantics=PeerConnection.SdpSemantics.UNIFIED_PLAN;
  peer=factory.createPeerConnection(config,this);
  source=factory.createVideoSource(true);
  helper=SurfaceTextureHelper.create("VoxoraScreen",egl.getEglBaseContext());
  capturer=new ScreenCapturerAndroid(consent,new MediaProjection.Callback(){
   public void onStop(){finishSession();}
   public void onCapturedContentResize(int w,int h){loop.post(()->{if(current==Capture.this&&w>0&&h>0)resize(w,h,false);});}
  });
  capturer.initialize(helper,getApplicationContext(),source.getCapturerObserver());
  DisplayMetrics dm=getResources().getDisplayMetrics();
  resize(dm.widthPixels,dm.heightPixels,true);
  video=factory.createVideoTrack("screen",source);
  peer.addTrack(video,Collections.singletonList("voxora"));
  peer.createOffer(new Description(){
   public void onCreateSuccess(SessionDescription d){loop.post(()->{if(current==Capture.this)peer.setLocalDescription(new Description(),d);});}
  },new MediaConstraints());
 }
 void resize(int w,int h,boolean start){
  double ratio=Math.min(1,1280.0/Math.max(w,h));
  int width=Math.max(2,((int)(w*ratio))&~1),height=Math.max(2,((int)(h*ratio))&~1);
  source.adaptOutputFormat(width,height,30);
  if(start)capturer.startCapture(width,height,30);else capturer.changeCaptureFormat(width,height,30);
 }
 public void onIceGatheringChange(PeerConnection.IceGatheringState state){
  if(state==PeerConnection.IceGatheringState.COMPLETE)loop.post(()->{
   if(current==this&&!offered&&owner!=null&&token.equals(owner.id)){
    offered=true;owner.send(token,"offer",peer.getLocalDescription().description);
   }
  });
 }
 void answer(String id,String sdp){
  if(token.equals(id)&&offered&&peer.getRemoteDescription()==null)
   peer.setRemoteDescription(new Description(),new SessionDescription(SessionDescription.Type.ANSWER,sdp));
 }
 void finishSession(){loop.post(()->{if(current==this)stopSelf();});}
 public void onConnectionChange(PeerConnection.PeerConnectionState s){
  if(s==PeerConnection.PeerConnectionState.FAILED)finishSession();
  if(s==PeerConnection.PeerConnectionState.DISCONNECTED)loop.postDelayed(()->{
   if(current==this&&peer.connectionState()==PeerConnection.PeerConnectionState.DISCONNECTED)stopSelf();
  },5000);
 }
 public void onTaskRemoved(Intent root){stopSelf();}
 public void onDestroy(){
  current=null;
  if(owner!=null&&token!=null&&token.equals(owner.id)){owner.id=null;owner.send(token,"stop","");owner=null;}
  if(capturer!=null){try{capturer.stopCapture();}catch(RuntimeException ignored){}capturer.dispose();}
  if(peer!=null)peer.dispose();
  if(video!=null)video.dispose();
  if(source!=null)source.dispose();
  if(helper!=null)helper.dispose();
  if(factory!=null)factory.dispose();
  if(egl!=null)egl.release();
  super.onDestroy();
 }
 class Description implements SdpObserver{
  public void onCreateSuccess(SessionDescription d){}
  public void onSetSuccess(){}
  public void onCreateFailure(String reason){finishSession();}
  public void onSetFailure(String reason){finishSession();}
 }
 public void onIceCandidate(IceCandidate c){}
 public void onIceCandidatesRemoved(IceCandidate[] c){}
 public void onIceConnectionChange(PeerConnection.IceConnectionState s){}
 public void onIceConnectionReceivingChange(boolean b){}
 public void onSignalingChange(PeerConnection.SignalingState s){}
 public void onAddStream(MediaStream s){}
 public void onRemoveStream(MediaStream s){}
 public void onDataChannel(DataChannel d){}
 public void onRenegotiationNeeded(){}
 public void onAddTrack(RtpReceiver r,MediaStream[] s){}
}
