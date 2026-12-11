package com.morbeez.driver.data.sync

import java.io.IOException
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

class RefusalTest {
    private fun http(code: Int) = HttpException(Response.error<Unit>(code, """{"error":{"message":"x"}}""".toResponseBody()))

    @Test fun `the trial ending keeps records on the phone and says so`() {
        assertEquals(SendFailure.READ_ONLY, Refusal.classify(http(402)))
        assertEquals(SyncNotice.Kind.READ_ONLY, Refusal.heldUpBy(http(402)))
    }

    @Test fun `an office error is said too, and tried again`() {
        assertEquals(SendFailure.TRANSIENT, Refusal.classify(http(503)))
        assertEquals(SyncNotice.Kind.OFFICE_ERROR, Refusal.heldUpBy(http(503)))
        assertEquals(SyncNotice.Kind.OFFICE_ERROR, Refusal.heldUpBy(http(401)))
    }

    @Test fun `no signal and one refused action are not a held-up office`() {
        assertNull(Refusal.heldUpBy(IOException("no route to host")))
        assertNull(Refusal.heldUpBy(WaitingForPhotos("Farm photos haven't uploaded yet")))
        assertEquals(SendFailure.REFUSED, Refusal.classify(http(400)))
        assertNull(Refusal.heldUpBy(http(400)))
    }
}
