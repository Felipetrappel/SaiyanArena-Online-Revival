using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;
public static class AndroidBuild {
 public static void Build() {
  var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
  new GameObject("Arena").AddComponent<ArenaPrototype>();
  EditorSceneManager.SaveScene(scene,"Assets/Arena.unity");
  PlayerSettings.SetApplicationIdentifier(BuildTargetGroup.Android,"com.saiyanarena.revival");
  PlayerSettings.productName="Saiyan Arena Revival";
  PlayerSettings.SetScriptingBackend(BuildTargetGroup.Android,ScriptingImplementation.IL2CPP);
  PlayerSettings.Android.targetArchitectures=AndroidArchitecture.ARM64;
  PlayerSettings.Android.minSdkVersion=AndroidSdkVersions.AndroidApiLevel26;
  PlayerSettings.Android.targetSdkVersion=AndroidSdkVersions.AndroidApiLevelAuto;
  PlayerSettings.defaultInterfaceOrientation=UIOrientation.LandscapeLeft;
  var report=BuildPipeline.BuildPlayer(new[]{"Assets/Arena.unity"},"Builds/SaiyanArena.apk",BuildTarget.Android,BuildOptions.None);
  if(report.summary.result!=UnityEditor.Build.Reporting.BuildResult.Succeeded) throw new System.Exception("Build failed");
 }
}