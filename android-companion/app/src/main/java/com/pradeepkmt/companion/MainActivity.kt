package com.pradeepkmt.companion
import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.*
import androidx.work.*
import java.util.concurrent.TimeUnit

class MainActivity : Activity() {
 private val prefs by lazy { getSharedPreferences("folder_sync", MODE_PRIVATE) }
 private lateinit var status: TextView
 private lateinit var server: EditText
 private lateinit var key: EditText
 override fun onCreate(savedInstanceState: Bundle?) {
  super.onCreate(savedInstanceState)
  val root=LinearLayout(this).apply { orientation=LinearLayout.VERTICAL; setPadding(24,28,24,24) }
  root.addView(TextView(this).apply { text="PRADEEP KMT · FOLDER SYNC"; textSize=21f })
  root.addView(TextView(this).apply { text="एक बार फोल्डर चुनें। नई फोटो अपने-आप Bot Gallery में भेजी जाएगी।"; setPadding(0,12,0,16) })
  server=EditText(this).apply { hint="Bot URL"; setText(prefs.getString("server","http://127.0.0.1:3000")) }
  key=EditText(this).apply { hint="Companion Key" }
  root.addView(server); root.addView(key)
  root.addView(Button(this).apply { text="＋ Add Folder"; setOnClickListener { startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION),41) } })
  root.addView(Button(this).apply { text="Start Auto Sync"; setOnClickListener { startSync() } })
  root.addView(Button(this).apply { text="Stop Auto Sync"; setOnClickListener { WorkManager.getInstance(this@MainActivity).cancelUniqueWork("pkm-folder-sync"); status.text="Sync stopped." } })
  status=TextView(this).apply { text="Selected folders: "+(prefs.getStringSet("folders",emptySet())?.size?:0); setPadding(0,18,0,0) }
  root.addView(status)
  root.addView(TextView(this).apply { text="Scan कम-से-कम हर 15 मिनट में होगी। Android इसे delay कर सकता है। इस build में मूल फोटो delete नहीं होती।"; setPadding(0,16,0,0) })
  setContentView(ScrollView(this).apply { addView(root) })
 }
 override fun onActivityResult(requestCode:Int,resultCode:Int,data:Intent?) {
  super.onActivityResult(requestCode,resultCode,data)
  if(requestCode==41 && resultCode==RESULT_OK) {
   val uri=data?.data?:return
   try { contentResolver.takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_:Exception) {}
   val set=prefs.getStringSet("folders",emptySet())?.toMutableSet()?:mutableSetOf(); set.add(uri.toString())
   prefs.edit().putStringSet("folders",set).apply(); status.text="Selected folders: "+set.size
  }
 }
 private fun startSync() {
  val url=server.text.toString().trim().trimEnd('/'); val secret=key.text.toString().trim()
  if(!url.startsWith("http://")&&!url.startsWith("https://")) { status.text="Valid Bot URL डालें।"; return }
  if(secret.length<32) { status.text="Dashboard से Companion Key चाहिए।"; return }
  prefs.edit().putString("server",url).putString("key",secret).apply()
  val req=PeriodicWorkRequestBuilder<FolderSyncWorker>(15,TimeUnit.MINUTES).setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build()
  WorkManager.getInstance(this).enqueueUniquePeriodicWork("pkm-folder-sync",ExistingPeriodicWorkPolicy.UPDATE,req)
  status.text="Auto Sync चालू।"
 }
}
