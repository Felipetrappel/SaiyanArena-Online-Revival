using UnityEngine;
public class ArenaPrototype : MonoBehaviour {
 Vector2 position = new Vector2(150,180);
 bool playing;
 int hp=100;
 void OnGUI(){
  float scale=Mathf.Min(Screen.width/800f,Screen.height/450f);
  GUI.matrix=Matrix4x4.TRS(new Vector3((Screen.width-800*scale)/2,(Screen.height-450*scale)/2,0),Quaternion.identity,new Vector3(scale,scale,1));
  GUI.Box(new Rect(0,0,800,450),"Saiyan Arena Revival — Prototype");
  if(!playing){if(GUI.Button(new Rect(280,170,240,70),"Treino offline")){playing=true;hp=100;}return;}
  GUI.Label(new Rect(20,35,300,30),"Energia: "+hp);
  GUI.Box(new Rect(position.x,position.y,40,65),"P1");
  GUI.Box(new Rect(600,180,40,65),"NPC");
  if(GUI.RepeatButton(new Rect(20,340,100,80),"<"))position.x-=180*Time.deltaTime;
  if(GUI.RepeatButton(new Rect(130,340,100,80),">"))position.x+=180*Time.deltaTime;
  position.x=Mathf.Clamp(position.x,0,760);
  if(GUI.Button(new Rect(650,340,130,80),"Ataque") && Mathf.Abs(position.x-600)<90)hp=Mathf.Max(0,hp-10);
  if(GUI.Button(new Rect(680,35,100,40),"Menu"))playing=false;
 }
}