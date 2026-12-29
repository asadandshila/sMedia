package com.smedia.manager

import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.DragEvent
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.smedia.manager.data.*
import com.smedia.manager.ui.theme.SMediaTheme
import com.smedia.manager.util.LocalBundleInfo
import com.smedia.manager.util.SplitApkInstaller
import kotlinx.coroutines.launch
import java.io.File

class MainActivity : ComponentActivity() {
    private val incomingUriState = mutableStateOf<Uri?>(null)
    private val installDoneTick = mutableIntStateOf(0)

    private val installResultReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val status = intent.getIntExtra(android.content.pm.PackageInstaller.EXTRA_STATUS, -1)
            when (status) {
                android.content.pm.PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                    } else {
                        @Suppress("DEPRECATION")
                        intent.getParcelableExtra(Intent.EXTRA_INTENT)
                    }
                    confirmIntent?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    if (confirmIntent != null) startActivity(confirmIntent)
                }
                android.content.pm.PackageInstaller.STATUS_SUCCESS -> {
                    Toast.makeText(context, "Installed successfully!", Toast.LENGTH_SHORT).show()
                    installDoneTick.intValue++
                }
                else -> {
                    val msg = intent.getStringExtra(android.content.pm.PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "Cancelled or failed"
                    Toast.makeText(context, "Install: $msg", Toast.LENGTH_LONG).show()
                    installDoneTick.intValue++
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val filter = IntentFilter(SplitApkInstaller.ACTION_INSTALL_RESULT)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(installResultReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(installResultReceiver, filter)
        }

        handleIncomingIntent(intent)

        // Enable Android split-screen / tablet / DeX drag-and-drop for .apk/.apkm/.apks/.xapk
        window.decorView.setOnDragListener { _, event ->
            when (event.action) {
                DragEvent.ACTION_DRAG_STARTED -> true
                DragEvent.ACTION_DROP -> {
                    requestDragAndDropPermissions(event)
                    val clip: ClipData? = event.clipData
                    val droppedUri = if (clip != null && clip.itemCount > 0) clip.getItemAt(0).uri else null
                    if (droppedUri != null) incomingUriState.value = droppedUri
                    true
                }
                else -> true
            }
        }

        setContent {
            var darkTheme by remember { mutableStateOf(SMediaRepository.isDarkTheme(this)) }
            SMediaTheme(darkTheme = darkTheme) {
                SMediaStandaloneApp(
                    darkTheme = darkTheme,
                    onToggleTheme = {
                        darkTheme = !darkTheme
                        SMediaRepository.setDarkTheme(this, darkTheme)
                    },
                    incomingUri = incomingUriState.value,
                    onConsumeIncomingUri = { incomingUriState.value = null },
                    installDoneTick = installDoneTick.intValue
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onDestroy() {
        super.onDestroy()
        try { unregisterReceiver(installResultReceiver) } catch (_: Exception) {}
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        val uri: Uri? = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            else -> null
        }
        if (uri != null) incomingUriState.value = uri
    }
}

private enum class Tab(val label: String, val icon: ImageVector) {
    APPS("Apps", Icons.Default.Apps),
    PATCHERS("Patchers", Icons.Default.Layers),
    UPDATES("Updates", Icons.Default.Notifications),
    SETTINGS("Settings", Icons.Default.Settings),
}

private fun openUrl(context: Context, url: String) {
    try {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    } catch (_: Exception) {
        Toast.makeText(context, "Cannot open URL", Toast.LENGTH_SHORT).show()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SMediaStandaloneApp(
    darkTheme: Boolean,
    onToggleTheme: () -> Unit,
    incomingUri: Uri?,
    onConsumeIncomingUri: () -> Unit,
    installDoneTick: Int,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var currentTab by remember { mutableStateOf(Tab.APPS) }
    var feed by remember { mutableStateOf<SMediaFeed?>(null) }
    var catalogData by remember { mutableStateOf<FullCatalogData?>(null) }
    var bundles by remember { mutableStateOf<List<CommunityBundleItem>>(emptyList()) }
    var loadingFeed by remember { mutableStateOf(false) }
    var loadingBundles by remember { mutableStateOf(false) }
    var progressMap by remember { mutableStateOf<Map<String, Int>>(emptyMap()) }
    var pendingBundle by remember { mutableStateOf<LocalBundleInfo?>(null) }
    var installingBundle by remember { mutableStateOf(false) }
    var canInstallUnknown by remember { mutableStateOf(SplitApkInstaller.canInstallPackages(context)) }
    var installQueue by remember { mutableStateOf<List<Triple<String, String, String>>>(emptyList()) }
    var queueActive by remember { mutableStateOf(false) }

    fun inspectAndShow(uri: Uri?, file: File? = null) {
        scope.launch {
            val info = SplitApkInstaller.inspect(context, uri, file)
            pendingBundle = info
        }
    }

    LaunchedEffect(incomingUri) {
        if (incomingUri != null) {
            inspectAndShow(incomingUri, null)
            onConsumeIncomingUri()
        }
    }

    val localPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) inspectAndShow(uri, null)
    }

    fun refreshFeed(force: Boolean = true) {
        loadingFeed = true
        canInstallUnknown = SplitApkInstaller.canInstallPackages(context)
        scope.launch {
            try {
                feed = SMediaRepository.loadFeed(context, force)
            } catch (e: Exception) {
                Toast.makeText(context, "Sync failed: ${e.message}", Toast.LENGTH_SHORT).show()
            } finally {
                loadingFeed = false
            }
        }
    }

    fun refreshBundles(force: Boolean = false) {
        loadingBundles = true
        scope.launch {
            try {
                val full = SMediaRepository.loadFullCatalog(context, force)
                if (full.apps.isNotEmpty()) {
                    catalogData = full
                }
                bundles = if (full.bundles.isNotEmpty()) full.bundles else SMediaRepository.fetchCommunityBundles(context)
            } catch (_: Exception) {
            } finally {
                loadingBundles = false
            }
        }
    }

    fun downloadAndInstall(key: String, url: String, fileName: String, autoCommit: Boolean = true) {
        canInstallUnknown = SplitApkInstaller.canInstallPackages(context)
        if (!canInstallUnknown) {
            Toast.makeText(context, "Enable 'Install unknown apps' for sMedia, then tap Install again.", Toast.LENGTH_LONG).show()
            SplitApkInstaller.openInstallPermissionSettings(context)
            queueActive = false
            installQueue = emptyList()
            return
        }
        scope.launch {
            try {
                progressMap = progressMap + (key to 1)
                val apkFile = SMediaRepository.downloadApk(context, url, fileName) { pct ->
                    progressMap = progressMap + (key to pct)
                }
                progressMap = progressMap - key
                val info = SplitApkInstaller.inspect(context, null, apkFile)
                if (autoCommit) {
                    val res = SplitApkInstaller.installBundle(context, info)
                    res.onSuccess {
                        Toast.makeText(context, "Installing $fileName...", Toast.LENGTH_SHORT).show()
                    }.onFailure {
                        Toast.makeText(context, "Install error: ${it.message}", Toast.LENGTH_LONG).show()
                        pendingBundle = info
                    }
                } else {
                    pendingBundle = info
                }
            } catch (e: Exception) {
                progressMap = progressMap - key
                Toast.makeText(context, "Download failed: ${e.message}", Toast.LENGTH_LONG).show()
                if (queueActive && installQueue.isNotEmpty()) {
                    installQueue = installQueue.drop(1)
                }
            }
        }
    }

    // Advance auto-install queue whenever Android finishes an install session
    LaunchedEffect(installDoneTick) {
        if (installDoneTick > 0) {
            refreshFeed(false)
            if (queueActive && installQueue.isNotEmpty()) {
                val nextQueue = installQueue.drop(1)
                installQueue = nextQueue
                val nextItem = nextQueue.firstOrNull()
                if (nextItem != null) {
                    downloadAndInstall(nextItem.first, nextItem.second, nextItem.third, autoCommit = true)
                } else {
                    queueActive = false
                    Toast.makeText(context, "Auto-install queue complete!", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    fun startAutoInstallQueue(items: List<Triple<String, String, String>>) {
        if (items.isEmpty()) {
            Toast.makeText(context, "All ready common apps are already installed!", Toast.LENGTH_SHORT).show()
            return
        }
        if (!SplitApkInstaller.canInstallPackages(context)) {
            Toast.makeText(context, "Allow 'Install unknown apps' for sMedia first.", Toast.LENGTH_LONG).show()
            SplitApkInstaller.openInstallPermissionSettings(context)
            return
        }
        installQueue = items
        queueActive = true
        val first = items.first()
        Toast.makeText(context, "Starting auto-install queue (${items.size} apps)...", Toast.LENGTH_SHORT).show()
        downloadAndInstall(first.first, first.second, first.third, autoCommit = true)
    }

    LaunchedEffect(Unit) {
        refreshFeed(force = true)
        refreshBundles()
    }

    Scaffold(
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface),
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Image(
                            painter = painterResource(id = R.drawable.smedia_logo),
                            contentDescription = "sMedia",
                            modifier = Modifier
                                .size(34.dp)
                                .clip(RoundedCornerShape(9.dp))
                                .background(MaterialTheme.colorScheme.surfaceVariant)
                                .padding(3.dp),
                            contentScale = ContentScale.Fit
                        )
                        Column {
                            Text("sMedia", fontWeight = FontWeight.Bold, fontSize = 18.sp)
                            Text(
                                feed?.sourceLabel ?: "Standalone Bundle Store",
                                fontSize = 11.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                },
                actions = {
                    IconButton(onClick = {
                        refreshFeed(true)
                        refreshBundles(true)
                    }) {
                        Icon(Icons.Default.Refresh, contentDescription = "Refresh feed")
                    }
                    IconButton(onClick = { localPicker.launch(arrayOf("*/*")) }) {
                        Icon(Icons.Default.FolderOpen, contentDescription = "Install .apk/.apkm/.apks/.xapk")
                    }
                }
            )
        },
        bottomBar = {
            NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                Tab.entries.forEach { tab ->
                    NavigationBarItem(
                        selected = currentTab == tab,
                        onClick = { currentTab = tab },
                        icon = { Icon(tab.icon, contentDescription = tab.label) },
                        label = { Text(tab.label, fontSize = 11.sp, maxLines = 1) }
                    )
                }
            }
        }
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
            when (currentTab) {
                Tab.APPS -> AppsScreen(
                    feed = feed,
                    catalogData = catalogData,
                    loading = loadingFeed,
                    progressMap = progressMap,
                    canInstallUnknown = canInstallUnknown,
                    queueSize = if (queueActive) installQueue.size else 0,
                    onRequestInstallPermission = { SplitApkInstaller.openInstallPermissionSettings(context) },
                    onStartAutoQueue = ::startAutoInstallQueue,
                    onCancelQueue = {
                        queueActive = false
                        installQueue = emptyList()
                    },
                    onOpenInstalledApp = { pkg ->
                        val launch = context.packageManager.getLaunchIntentForPackage(pkg)
                        if (launch != null) context.startActivity(launch)
                        else Toast.makeText(context, "Cannot launch $pkg", Toast.LENGTH_SHORT).show()
                    },
                    onPickBundle = { localPicker.launch(arrayOf("*/*")) },
                    onLoadLink = { url ->
                        val clean = url.trim()
                        val isDirect = Regex("\\.(apk|apkm|apks|xapk)(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(clean) ||
                            clean.contains("/releases/download/")
                        if (isDirect) {
                            val name = clean.substringAfterLast('/').substringBefore('?').ifBlank { "bundle.apk" }
                            downloadAndInstall("link-autoload", clean, name, autoCommit = true)
                        } else {
                            Toast.makeText(context, "Opening store page in browser — share/open the saved bundle with sMedia!", Toast.LENGTH_LONG).show()
                            openUrl(context, clean)
                        }
                    },
                    onDownloadInstall = { k, u, n -> downloadAndInstall(k, u, n, autoCommit = true) },
                    onOpenUrl = { openUrl(context, it) }
                )

                Tab.PATCHERS -> PatchersScreen(
                    feed = feed,
                    bundles = bundles,
                    loading = loadingBundles,
                    onOpenUrl = { openUrl(context, it) }
                )

                Tab.UPDATES -> UpdatesScreen(
                    feed = feed,
                    onTriggerBuild = {
                        scope.launch {
                            try {
                                val msg = SMediaRepository.triggerGithubBuild(context)
                                Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
                            } catch (e: Exception) {
                                Toast.makeText(context, e.message ?: "Failed", Toast.LENGTH_LONG).show()
                            }
                        }
                    },
                    onOpenUrl = { openUrl(context, it) }
                )

                Tab.SETTINGS -> SettingsScreen(
                    feed = feed,
                    darkTheme = darkTheme,
                    onToggleTheme = onToggleTheme,
                    onSaved = { refreshFeed(true) },
                    onCheckUpdates = {
                        refreshFeed(true)
                        val latest = feed?.clients?.version
                        val msg = if (latest != null && SMediaRepository.isNewerVersion("2.6.0", latest)) {
                            "Update available: sMedia v$latest"
                        } else {
                            "Checking latest sMedia release..."
                        }
                        Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()
                    },
                    onInstallUpdate = { url ->
                        downloadAndInstall("smedia-self-update", url, "sMedia.apk")
                    },
                    onOpenUrl = { openUrl(context, it) }
                )
            }
        }
    }

    // Split Bundle / APK Installer Confirmation Dialog
    val activeBundle = pendingBundle
    if (activeBundle != null) {
        AlertDialog(
            onDismissRequest = { if (!installingBundle) pendingBundle = null },
            title = {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(activeBundle.appName, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    Surface(color = MaterialTheme.colorScheme.primaryContainer, shape = RoundedCornerShape(6.dp)) {
                        Text(
                            activeBundle.format.uppercase(),
                            fontSize = 11.sp,
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                        )
                    }
                }
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(activeBundle.packageName, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
                    Text("Version: ${activeBundle.versionName}", fontSize = 12.sp)
                    Text(
                        if (activeBundle.format == "apk") "Standalone APK" else "${activeBundle.splitCount} split APK(s) inside bundle",
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = !installingBundle,
                    onClick = {
                        installingBundle = true
                        scope.launch {
                            val res = SplitApkInstaller.installBundle(context, activeBundle)
                            installingBundle = false
                            pendingBundle = null
                            res.onSuccess {
                                Toast.makeText(context, it, Toast.LENGTH_SHORT).show()
                            }.onFailure {
                                Toast.makeText(context, "Error: ${it.message}", Toast.LENGTH_LONG).show()
                            }
                        }
                    }
                ) {
                    Text(if (installingBundle) "Installing..." else "Install Now")
                }
            },
            dismissButton = {
                TextButton(enabled = !installingBundle, onClick = { pendingBundle = null }) {
                    Text("Cancel")
                }
            }
        )
    }
}

@Composable
private fun AppsScreen(
    feed: SMediaFeed?,
    catalogData: FullCatalogData?,
    loading: Boolean,
    progressMap: Map<String, Int>,
    canInstallUnknown: Boolean,
    queueSize: Int,
    onRequestInstallPermission: () -> Unit,
    onStartAutoQueue: (List<Triple<String, String, String>>) -> Unit,
    onCancelQueue: () -> Unit,
    onOpenInstalledApp: (String) -> Unit,
    onPickBundle: () -> Unit,
    onLoadLink: (String) -> Unit,
    onDownloadInstall: (String, String, String) -> Unit,
    onOpenUrl: (String) -> Unit,
) {
    var selectedCategory by remember { mutableStateOf("All") }
    var search by remember { mutableStateOf("") }
    var linkInput by remember { mutableStateOf("") }
    var selectedVariants by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var visibleLimit by remember { mutableIntStateOf(50) }

    val mergedApps = remember(feed, catalogData) {
        val ciApps = feed?.apps ?: emptyList()
        val seenPkgs = ciApps.map { it.packageName.lowercase() }.toSet()
        val extras = (catalogData?.apps ?: emptyList()).filter { !seenPkgs.contains(it.packageName.lowercase()) }
        ciApps + extras
    }

    val cats = remember(feed, catalogData, mergedApps) {
        val dyn = linkedSetOf("All", "CI Pipeline", "Featured")
        (feed?.categories ?: emptyList()).forEach { dyn.add(it) }
        (catalogData?.categories ?: emptyList()).forEach { dyn.add(it) }
        dyn.toList()
    }

    val apps = remember(mergedApps, selectedCategory, search) {
        mergedApps.filter { app ->
            val catOk = when (selectedCategory) {
                "All" -> true
                "CI Pipeline" -> !app.isCatalogOnly
                "Featured" -> app.isFeatured
                else -> app.category == selectedCategory
            }
            val qOk = search.isBlank() ||
                app.name.contains(search, true) ||
                app.packageName.contains(search, true) ||
                app.topBundles.any { it.contains(search, true) }
            catOk && qOk
        }
    }
    val visibleApps = remember(apps, visibleLimit) { apps.take(visibleLimit) }
    val remaining = (apps.size - visibleApps.size).coerceAtLeast(0)

    Column(modifier = Modifier.fillMaxSize()) {
        // Permission banner + One-tap Auto-Install All Common Apps Card
        val missingReady = remember(feed) {
            val all = feed?.apps ?: emptyList()
            val ordered = all.sortedBy { if (it.id == "morphe-microg") 0 else if (it.category == "Companions") 1 else 2 }
            ordered.mapNotNull { app ->
                val v = app.variants.firstOrNull { it.status == "ready" && !it.downloadUrl.isNullOrBlank() } ?: return@mapNotNull null
                val alreadyInstalled = if (app.sideBySide && app.category != "Companions") app.isPatchedInstalled else app.isInstalled
                if (alreadyInstalled) null else Triple("${app.id}:${v.id}", v.downloadUrl!!, v.fileName ?: "sMedia-${app.id}.apk")
            }
        }
        if (!canInstallUnknown) {
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        "Enable 'Install unknown apps' for automatic 1-tap installs",
                        fontSize = 11.sp,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.weight(1f)
                    )
                    Spacer(Modifier.width(8.dp))
                    Button(onClick = onRequestInstallPermission, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)) {
                        Text("Allow", fontSize = 11.sp)
                    }
                }
            }
        } else if (queueSize > 0 || missingReady.isNotEmpty()) {
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        if (queueSize > 0) "Auto-installing queue ($queueSize left)..."
                        else "${missingReady.size} ready common app(s) not installed yet",
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.weight(1f)
                    )
                    Spacer(Modifier.width(8.dp))
                    if (queueSize > 0) {
                        OutlinedButton(onClick = onCancelQueue, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)) {
                            Text("Stop", fontSize = 11.sp)
                        }
                    } else {
                        Button(onClick = { onStartAutoQueue(missingReady) }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)) {
                            Icon(Icons.Default.Download, contentDescription = null, modifier = Modifier.size(14.dp))
                            Spacer(Modifier.width(4.dp))
                            Text("Auto-Install All", fontSize = 11.sp)
                        }
                    }
                }
            }
        }

        // Inline Drop / Pick Bundle + Link Auto-Load Card
        Card(
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)
        ) {
            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(
                        value = linkInput,
                        onValueChange = { linkInput = it },
                        placeholder = { Text("Paste APKMirror/APKPure/direct link...", fontSize = 12.sp) },
                        singleLine = true,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.weight(1f)
                    )
                    Button(
                        onClick = {
                            if (linkInput.isNotBlank()) onLoadLink(linkInput)
                        },
                        enabled = linkInput.isNotBlank(),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp)
                    ) {
                        Text("Load", fontSize = 12.sp)
                    }
                }
                val linkPct = progressMap["link-autoload"]
                if (linkPct != null) {
                    LinearProgressIndicator(progress = { linkPct / 100f }, modifier = Modifier.fillMaxWidth())
                    Text("Auto-loading bundle $linkPct%...", fontSize = 11.sp, color = MaterialTheme.colorScheme.primary)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    OutlinedButton(onClick = onPickBundle, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)) {
                        Icon(Icons.Default.UploadFile, contentDescription = null, modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Pick / Drop .apk .apkm .apks .xapk", fontSize = 11.sp)
                    }
                }
            }
        }

        OutlinedTextField(
            value = search,
            onValueChange = {
                search = it
                visibleLimit = 50
            },
            placeholder = { Text("Search ${mergedApps.size} apps, packages, or repos...", fontSize = 13.sp) },
            leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
            singleLine = true,
            shape = RoundedCornerShape(14.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp)
        )

        Spacer(Modifier.height(6.dp))
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(cats) { cat ->
                FilterChip(
                    selected = selectedCategory == cat,
                    onClick = {
                        selectedCategory = cat
                        visibleLimit = 50
                    },
                    label = { Text(cat, fontSize = 12.sp) }
                )
            }
        }

        if (loading && feed == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                item {
                    Text(
                        "Showing ${visibleApps.size} of ${apps.size} apps",
                        fontSize = 11.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
                items(visibleApps, key = { it.id }) { app ->
                    if (app.isCatalogOnly) {
                        Card(
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                            shape = RoundedCornerShape(16.dp),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    if (app.iconUrl != null) {
                                        AsyncImage(
                                            model = app.iconUrl,
                                            contentDescription = app.name,
                                            modifier = Modifier.size(44.dp).clip(RoundedCornerShape(11.dp)),
                                            contentScale = ContentScale.Fit
                                        )
                                    } else {
                                        Box(
                                            modifier = Modifier.size(44.dp).clip(RoundedCornerShape(11.dp)).background(MaterialTheme.colorScheme.surfaceVariant),
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Text(app.name.take(1).uppercase(), fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                                        }
                                    }
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(app.name, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text(app.packageName, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        if (app.sideBySide && !app.patchedPackageName.isNullOrBlank()) {
                                            Text(
                                                "Side-by-side: ${app.patchedPackageName}",
                                                fontSize = 10.sp,
                                                fontFamily = FontFamily.Monospace,
                                                color = MaterialTheme.colorScheme.primary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                        Text(
                                            "${app.category} • ${app.bundleCount} bundles • ${app.patchCount} patches",
                                            fontSize = 11.sp,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                }
                                if (app.topBundles.isNotEmpty()) {
                                    Text(
                                        app.topBundles.joinToString(" · "),
                                        fontSize = 11.sp,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedButton(onClick = { onOpenUrl(app.apkMirrorUrl) }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)) {
                                        Text("APKMirror", fontSize = 11.sp)
                                    }
                                    OutlinedButton(onClick = { onOpenUrl(app.apkPureUrl) }, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)) {
                                        Text("APKPure", fontSize = 11.sp)
                                    }
                                    Button(
                                        onClick = {
                                            val qName = Uri.encode(app.name)
                                            val qCat = Uri.encode(app.category)
                                            val qBundles = Uri.encode(app.topBundleRepos.joinToString(","))
                                            onOpenUrl("https://smedia-b1a24b0e.reverhost.com/?tab=merger&pkg=${Uri.encode(app.packageName)}&name=$qName&category=$qCat&bundles=$qBundles")
                                        },
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)
                                    ) {
                                        Text("Customize", fontSize = 11.sp)
                                    }
                                }
                            }
                        }
                    } else {
                        val chosen = app.variants.firstOrNull { it.id == selectedVariants[app.id] } ?: app.variants.firstOrNull()
                        if (chosen != null) {
                            val key = "${app.id}:${chosen.id}"
                            val pct = progressMap[key]
                            val isReady = chosen.status == "ready" && !chosen.downloadUrl.isNullOrBlank()

                            Card(
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                                shape = RoundedCornerShape(16.dp),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                        if (app.iconUrl != null) {
                                            AsyncImage(
                                                model = app.iconUrl,
                                                contentDescription = app.name,
                                                modifier = Modifier.size(44.dp).clip(RoundedCornerShape(11.dp)),
                                                contentScale = ContentScale.Fit
                                            )
                                        } else {
                                            Box(
                                                modifier = Modifier.size(44.dp).clip(RoundedCornerShape(11.dp)).background(MaterialTheme.colorScheme.surfaceVariant),
                                                contentAlignment = Alignment.Center
                                            ) {
                                                Text(app.name.take(1), fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                                            }
                                        }
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(app.name, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                            Text(app.packageName, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                            if (app.sideBySide && !app.patchedPackageName.isNullOrBlank()) {
                                                Text(
                                                    "Side-by-side: ${app.patchedPackageName}",
                                                    fontSize = 10.sp,
                                                    fontFamily = FontFamily.Monospace,
                                                    color = MaterialTheme.colorScheme.primary,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                            }
                                            val statusText = when {
                                                app.isInstalled && app.isPatchedInstalled -> "Original v${app.installedVersion} • sMedia v${app.patchedInstalledVersion}"
                                                app.isPatchedInstalled -> "sMedia v${app.patchedInstalledVersion} installed"
                                                app.isInstalled -> "Original v${app.installedVersion} • ${app.category}"
                                                else -> app.category
                                            }
                                            Text(
                                                statusText,
                                                fontSize = 11.sp,
                                                color = if (app.isInstalled || app.isPatchedInstalled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
                                            )
                                        }
                                    }

                                    if (app.variants.size > 1) {
                                        LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            items(app.variants) { v ->
                                                FilterChip(
                                                    selected = v.id == chosen.id,
                                                    onClick = { selectedVariants = selectedVariants + (app.id to v.id) },
                                                    label = { Text(v.label, fontSize = 11.sp) }
                                                )
                                            }
                                        }
                                    }

                                    Text(app.description, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)

                                    if (pct != null) {
                                        LinearProgressIndicator(progress = { pct / 100f }, modifier = Modifier.fillMaxWidth())
                                        Text("Downloading & auto-installing $pct%...", fontSize = 11.sp, color = MaterialTheme.colorScheme.primary)
                                    } else if (isReady) {
                                        val targetPkgToOpen = if (app.sideBySide && !app.patchedPackageName.isNullOrBlank()) app.patchedPackageName else app.packageName
                                        val installedVer = if (app.sideBySide && app.category != "Companions") app.patchedInstalledVersion else app.installedVersion
                                        val isUpToDate = installedVer != null && !SMediaRepository.isNewerVersion(installedVer, chosen.version)
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            Button(
                                                onClick = {
                                                    onDownloadInstall(key, chosen.downloadUrl!!, chosen.fileName ?: "sMedia-${app.id}.apk")
                                                }
                                            ) {
                                                Icon(Icons.Default.Download, contentDescription = null, modifier = Modifier.size(16.dp))
                                                Spacer(Modifier.width(6.dp))
                                                Text(
                                                    when {
                                                        installedVer != null && !isUpToDate -> "Update v${chosen.version.removePrefix("v")}"
                                                        installedVer != null -> "Reinstall v${chosen.version.removePrefix("v")}"
                                                        else -> "Install v${chosen.version.removePrefix("v")}"
                                                    },
                                                    fontSize = 12.sp
                                                )
                                            }
                                            if (installedVer != null) {
                                                OutlinedButton(onClick = { onOpenInstalledApp(targetPkgToOpen) }) {
                                                    Text("Open", fontSize = 12.sp)
                                                }
                                            }
                                            if (app.category != "Companions") {
                                                OutlinedButton(
                                                    onClick = {
                                                        val qName = Uri.encode(app.name)
                                                        val qCat = Uri.encode(app.category)
                                                        onOpenUrl("https://smedia-b1a24b0e.reverhost.com/?tab=merger&pkg=${Uri.encode(app.packageName)}&name=$qName&category=$qCat")
                                                    },
                                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)
                                                ) {
                                                    Text("Customize", fontSize = 11.sp)
                                                }
                                            }
                                        }
                                    } else {
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            OutlinedButton(onClick = { onOpenUrl(app.apkMirrorUrl) }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)) {
                                                Text("APKMirror", fontSize = 11.sp)
                                            }
                                            OutlinedButton(onClick = { onOpenUrl(app.apkPureUrl) }, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)) {
                                                Text("APKPure", fontSize = 11.sp)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if (remaining > 0) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                            OutlinedButton(onClick = { visibleLimit += 50 }) {
                                Text("Load more ($remaining remaining)", fontSize = 12.sp)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PatchersScreen(
    feed: SMediaFeed?,
    bundles: List<CommunityBundleItem>,
    loading: Boolean,
    onOpenUrl: (String) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        item { Text("Tracked Patchers", fontWeight = FontWeight.SemiBold, fontSize = 15.sp) }
        items(feed?.patchers ?: emptyList(), key = { it.id }) { p ->
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(16.dp)) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(p.name, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                        if (p.latestVersion != null) Text(p.latestVersion, fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = MaterialTheme.colorScheme.primary)
                    }
                    Text(p.description, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    TextButton(onClick = { onOpenUrl(p.repoUrl) }, contentPadding = PaddingValues(0.dp)) {
                        Text("Open repository", fontSize = 12.sp)
                    }
                }
            }
        }
        item {
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text("Search ${bundles.size} community bundles...", fontSize = 13.sp) },
                leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                singleLine = true,
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth()
            )
        }
        if (loading && bundles.isEmpty()) {
            item { Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() } }
        }
        val filtered = bundles.filter {
            query.isBlank() || it.name.contains(query, true) || it.repo.contains(query, true) || it.description.contains(query, true)
        }
        items(filtered, key = { it.repo }) { b ->
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(14.dp)) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(b.name, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    Text(b.repo, fontSize = 11.sp, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (b.description.isNotBlank()) Text(b.description, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("${b.patchCount} patches • ★ ${b.stars}", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        TextButton(onClick = { onOpenUrl(b.githubUrl) }) { Text("GitHub", fontSize = 12.sp) }
                    }
                }
            }
        }
    }
}

@Composable
private fun UpdatesScreen(
    feed: SMediaFeed?,
    onTriggerBuild: () -> Unit,
    onOpenUrl: (String) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer), shape = RoundedCornerShape(16.dp)) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("GitHub Actions Automation", fontWeight = FontWeight.Bold, fontSize = 15.sp, color = MaterialTheme.colorScheme.onPrimaryContainer)
                    Text(
                        "Supports .apk, .apkm, .apks, and .xapk split bundles automatically merged via APKEditor.",
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.85f)
                    )
                    Button(onClick = onTriggerBuild) {
                        Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Trigger APK Build", fontSize = 12.sp)
                    }
                }
            }
        }
        items(feed?.updates ?: emptyList(), key = { it.id }) { u ->
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(14.dp)) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("${u.appName} • ${u.version}", fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                    Text(u.summary, fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (u.downloadUrl != null) {
                        TextButton(onClick = { onOpenUrl(u.downloadUrl) }, contentPadding = PaddingValues(0.dp)) {
                            Text("Open release", fontSize = 12.sp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsScreen(
    feed: SMediaFeed?,
    darkTheme: Boolean,
    onToggleTheme: () -> Unit,
    onSaved: () -> Unit,
    onCheckUpdates: () -> Unit,
    onInstallUpdate: (String) -> Unit,
    onOpenUrl: (String) -> Unit,
) {
    val context = LocalContext.current
    var repo by remember { mutableStateOf(SMediaRepository.getGithubRepo(context)) }
    var manifestUrl by remember { mutableStateOf(SMediaRepository.getManifestUrl(context)) }
    var token by remember { mutableStateOf(SMediaRepository.getGithubToken(context)) }
    val currentVer = "2.6.0"
    val latestClient = feed?.clients
    val updateAvailable = latestClient != null && SMediaRepository.isNewerVersion(currentVer, latestClient.version)

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(16.dp)) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("GitHub Pipeline Feed", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    OutlinedTextField(value = repo, onValueChange = { repo = it }, label = { Text("GitHub Repo (owner/repo)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = manifestUrl, onValueChange = { manifestUrl = it }, label = { Text("Custom manifest URL (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = token, onValueChange = { token = it }, label = { Text("GitHub PAT (optional, trigger builds)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Button(onClick = {
                        SMediaRepository.savePipelineSettings(context, repo, manifestUrl, token)
                        Toast.makeText(context, "Saved & syncing feed", Toast.LENGTH_SHORT).show()
                        onSaved()
                    }) {
                        Text("Save & Sync")
                    }
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(16.dp)) {
                Row(modifier = Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(if (darkTheme) "Botanical Obsidian (Dark)" else "Porcelain Sage (Light)", fontSize = 14.sp)
                    Switch(checked = darkTheme, onCheckedChange = { onToggleTheme() })
                }
            }
        }
        item {
            Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), shape = RoundedCornerShape(16.dp)) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("sMedia v$currentVer", fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Text(
                        if (updateAvailable) "Update available: v${latestClient!!.version}"
                        else "Up to date • Side-by-side cloning (smedia.<app>.com), split bundles, and link auto-loading.",
                        fontSize = 12.sp,
                        color = if (updateAvailable) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = onCheckUpdates) {
                            Text("Check updates", fontSize = 12.sp)
                        }
                        if (updateAvailable && !latestClient?.androidApkUrl.isNullOrBlank()) {
                            Button(onClick = { onInstallUpdate(latestClient!!.androidApkUrl!!) }) {
                                Text("Update v${latestClient.version}", fontSize = 12.sp)
                            }
                        }
                    }
                    TextButton(onClick = { onOpenUrl("https://morphe-patches.software/") }, contentPadding = PaddingValues(0.dp)) {
                        Text("Browse morphe-patches.software")
                    }
                }
            }
        }
    }
}
