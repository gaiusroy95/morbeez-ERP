package com.morbeez.driver

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import com.morbeez.driver.data.i18n.AppLanguage
import com.morbeez.driver.data.mode.AppModeStore
import com.morbeez.driver.data.security.TokenStore
import com.morbeez.driver.data.sync.SyncWorker
import com.morbeez.driver.ui.nav.MorbeezNavGraph
import com.morbeez.driver.ui.owner.OwnerActivity
import com.morbeez.driver.ui.theme.Fresh
import com.morbeez.driver.ui.theme.MorbeezTheme
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

// One install, two apps: the launcher, the driver's own screens — scoped to
// the driver's actual job: today's route, delivery confirmation,
// cash/payment collection, shortage/spoilage reporting, never a shrunk
// version of the web admin (System Architecture, MOB.4) — and owner mode,
// which is the owner web app itself (OwnerActivity).
@AndroidEntryPoint
class MainActivity : ComponentActivity() {

    @Inject lateinit var tokenStore: TokenStore
    @Inject lateinit var modeStore: AppModeStore

    // Counts "open the driver screens" from owner mode: a driver who signed in under Owner.
    private var openDriverRequests by mutableIntStateOf(0)
    private val ownerMode = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == OwnerActivity.RESULT_OPEN_DRIVER) openDriverRequests++
    }

    // Every screen speaks the language chosen on this phone.
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(AppLanguage.wrap(newBase))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MorbeezTheme(darkBars = true) {
                Surface(modifier = Modifier, color = Fresh.bg) {
                    MorbeezNavGraph(
                        tokenStore = tokenStore,
                        modeStore = modeStore,
                        onOpenOwner = { ownerMode.launch(Intent(this, OwnerActivity::class.java)) },
                        openDriverRequests = openDriverRequests,
                    )
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        // App-foregrounded is one of the two sync triggers alongside the
        // periodic background pass (Driver App Architecture, DRV.5) — a
        // driver reopening the app after a signal dead zone shouldn't have
        // to wait for the next scheduled tick. Only a driver has anything to sync.
        if (tokenStore.isLoggedIn()) SyncWorker.requestNow(this)
    }
}
