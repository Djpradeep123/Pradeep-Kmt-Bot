package com.pradeepkmt.companion
import android.content.Context
import android.util.Base64
import androidx.documentfile.provider.DocumentFile
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

class FolderSyncWorker(ctx:Context,params:WorkerParameters):CoroutineWorker(ctx,params) {
 override suspend fun doWork():Result {
  val prefs=applicationContext.getSharedPreferences("folder_sync",Context.MODE_PRIVATE)
  val base=prefs.getString("server","")?: ""; val key=prefs.getString("key","")?: ""
  val folders=prefs.getStringSet("folders",emptySet())?:emptySet()
  if(base.isBlank()||key.length<32||folders.isEmpty()) return Result.failure()
  val seen=prefs.getStringSet("uploaded",emptySet())?.toMutableSet()?:mutableSetOf()
  try {
   for(tree in folders) {
    val root=DocumentFile.fromTreeUri(applicationContext,android.net.Uri.parse(tree))?:continue
    val stack=ArrayDeque<DocumentFile>(); stack.add(root)
    while(stack.isNotEmpty()) {
     for(file in stack.removeLast().listFiles()) {
      if(file.isDirectory) { stack.add(file); continue }
      val mime=file.type?:continue
      if(mime !in listOf("image/jpeg","image/png","image/webp")) continue
      if(file.length()<=0||file.length()>8L*1024*1024) continue
      val bytes=applicationContext.contentResolver.openInputStream(file.uri)?.use { input -> ByteArrayOutputStream().also { input.copyTo(it) }.toByteArray() }?:continue
      val hash=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
      if(hash in seen) continue
      val encoded=Base64.encodeToString(bytes,Base64.NO_WRAP)
      val payload="""{"mime":"$mime","data":"data:$mime;base64,$encoded"}"""
      val conn=(URL("$base/api/companion/upload").openConnection() as HttpURLConnection).apply {
       requestMethod="POST"; connectTimeout=15000; readTimeout=30000; doOutput=true
       setRequestProperty("Content-Type","application/json"); setRequestProperty("X-Companion-Key",key)
      }
      conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
      val code=conn.responseCode
      val response=(if(code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() }?:""
      conn.disconnect()
      if(code !in 200..299||!response.contains("\"ok\":true")) return Result.retry()
      seen.add(hash)
     }
    }
   }
   prefs.edit().putStringSet("uploaded",seen).apply()
   return Result.success()
  } catch(_:Exception) { return Result.retry() }
 }
}
