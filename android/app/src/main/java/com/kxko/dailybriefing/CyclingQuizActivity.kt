package com.kxko.dailybriefing

import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future

private data class QuizQuestion(
    val id: String,
    val subject: String,
    val prompt: String,
    val options: List<String>,
    val correctIndex: Int,
    val explanation: String,
    val languageTag: String = "de-DE",
    val sourceId: String? = null
)

private data class ScheduledReview(val question: QuizQuestion, val dueAfterAnswer: Int)

class CyclingQuizActivity : ComponentActivity() {

    private val handler = Handler(Looper.getMainLooper())
    private var mediaSession: MediaSessionCompat? = null
    private var ttsReady by mutableStateOf(true)
    private var studyLoaded by mutableStateOf(false)
    private var isLoadingStudy by mutableStateOf(false)
    private var studyEmail by mutableStateOf("")
    private var studyPassword by mutableStateOf("")
    private val studyRepository by lazy { StudyQuizRepository(applicationContext) }
    private val studyStats by lazy { StudyStats(applicationContext) }
    private var statsSnapshot by mutableStateOf(
        StudySnapshot("", 0, 0, 10, 0, 0, false, emptyList(), 0, 0, 0, 0)
    )
    private var signedIn by mutableStateOf(false)
    private var pickedIndex by mutableStateOf<Int?>(null)
    private var sessionRecorded = false
    private var started by mutableStateOf(false)
    private var acceptingAnswers by mutableStateOf(false)
    private var finished by mutableStateOf(false)
    private var currentQuestion by mutableStateOf<QuizQuestion?>(null)
    private var statusText by mutableStateOf("Bitte nur im Stillstand starten. Achte beim Radfahren immer auf den Verkehr.")
    private var voiceError by mutableStateOf("")
    private var retryVoiceText: String? = null
    private var retryVoiceLanguage: String? = null
    private var retryVoiceCompletion: (() -> Unit)? = null
    private var answerCount by mutableStateOf(0)
    private var correctCount by mutableStateOf(0)
    private var utteranceNumber = 0

    // Only true while this screen is in the foreground. Media-button presses from other apps are ignored otherwise.
    private var screenVisible = false

    // ElevenLabs is mandatory. The quiz never falls back to device text-to-speech.
    private val voiceExecutor: ExecutorService = Executors.newFixedThreadPool(3)
    private val voiceCache = HashMap<String, ByteArray>()
    private val voiceInflight = HashMap<String, Future<ByteArray?>>()
    private var voicePlayer: MediaPlayer? = null
    private var speakToken = 0
    private var lastVoiceError = ""
    private var aiVoiceEnabled by mutableStateOf(true)

    private var questionBank = emptyList<QuizQuestion>()

    private var remainingQuestions = mutableListOf<QuizQuestion>()
    private val scheduledReviews = mutableListOf<ScheduledReview>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        signedIn = studyRepository.hasSession()
        statsSnapshot = studyStats.snapshot()

        ttsReady = true // Quiz readiness does not depend on a device speech engine.

        mediaSession = MediaSessionCompat(this, "KxkoCyclingQuiz").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onSkipToPrevious() = sendAnswerFromWatch(0)
                override fun onPlay() = sendAnswerFromWatch(1)
                override fun onPause() = sendAnswerFromWatch(1)
                override fun onSkipToNext() = sendAnswerFromWatch(2)
            })
            setFlags(MediaSessionCompat.FLAG_HANDLES_MEDIA_BUTTONS or MediaSessionCompat.FLAG_HANDLES_TRANSPORT_CONTROLS)
        }

        setContent {
            val card = currentQuestion?.let { QuizCardUi(it.subject, it.prompt, it.options, it.correctIndex, it.explanation) }
            val snap = statsSnapshot
            CyclingQuizScreen(
                state = QuizScreenState(
                    started = started,
                    finished = finished,
                    ttsReady = ttsReady,
                    studyLoaded = studyLoaded,
                    isLoadingStudy = isLoadingStudy,
                    signedIn = signedIn,
                    email = studyEmail,
                    password = studyPassword,
                    card = card,
                    pickedIndex = pickedIndex,
                    statusText = statusText,
                    voiceError = voiceError,
                    answerCount = answerCount,
                    correctCount = correctCount,
                    acceptingAnswers = acceptingAnswers,
                    aiVoiceEnabled = aiVoiceEnabled,
                    sherpaInstalled = false,
                    streak = snap.streak,
                    answeredToday = snap.answeredToday,
                    goal = snap.goal
                ),
                actions = QuizScreenActions(
                    onEmail = { studyEmail = it },
                    onPassword = { studyPassword = it },
                    onLoad = { loadStudyQuestions() },
                    onStart = { startQuiz() },
                    onAnswer = { submitAnswer(it) },
                    onRetryVoice = { retryVoice() },
                    onFinish = { finishQuiz() },
                    onReset = { resetQuiz() },
                    onSherpa = {},
                    onBack = { finish() }
                )
            )
        }
    }

    override fun onResume() {
        super.onResume()
        screenVisible = true
    }

    override fun onPause() {
        screenVisible = false
        // Leaving the screen ends the session: no more questions, no speech, and no media-button answers.
        if (started || acceptingAnswers) finishQuiz()
        stopVoicePlayer()
        speakToken++
        mediaSession?.isActive = false
        handler.removeCallbacksAndMessages(null)
        super.onPause()
    }

    private fun sendAnswerFromWatch(index: Int) {
        // Ignore media-button presses from other apps unless this quiz is open and waiting for an answer.
        if (!screenVisible || !started || !acceptingAnswers) return
        runOnUiThread { submitAnswer(index) }
    }

    private fun loadStudyQuestions() {
        if (isLoadingStudy) return
        isLoadingStudy = true
        statusText = "Anmeldung und Tests werden geladen …"
        Thread {
            try {
                if (!(signedIn && studyEmail.isBlank())) studyRepository.signIn(studyEmail, studyPassword)
                val loaded = studyRepository.loadUpcomingQuestions()
                runOnUiThread {
                    questionBank = loaded.map { item ->
                        QuizQuestion(item.id, item.subject, item.prompt, item.options, item.correctIndex, item.explanation, sourceId = item.sourceId)
                    }
                    studyLoaded = true
                    signedIn = true
                    isLoadingStudy = false
                    studyPassword = ""
                    statusText = "${questionBank.size} Fragen aus deinen gespeicherten Tests geladen. Der nächste Test kommt zuerst."
                }
            } catch (error: Exception) {
                runOnUiThread {
                    isLoadingStudy = false
                    statusText = error.message ?: "Tests konnten nicht geladen werden."
                }
            }
        }.start()
    }

    private fun startQuiz() {
        if (!ttsReady || !studyLoaded || started) return
        started = true
        finished = false
        sessionRecorded = false
        pickedIndex = null
        answerCount = 0
        correctCount = 0
        remainingQuestions = questionBank.toMutableList()
        scheduledReviews.clear()
        mediaSession?.isActive = true
        updateMediaSession()
        nextQuestion()
    }

    private fun nextQuestion() {
        acceptingAnswers = false
        val dueIndex = scheduledReviews.indexOfFirst { it.dueAfterAnswer <= answerCount }
        val next = when {
            dueIndex >= 0 -> scheduledReviews.removeAt(dueIndex).question
            remainingQuestions.isNotEmpty() -> remainingQuestions.removeAt(0)
            scheduledReviews.isNotEmpty() -> scheduledReviews.removeAt(0).question
            else -> null
        }
        if (next == null) {
            finished = true
            started = false
            currentQuestion = null
            pickedIndex = null
            recordSessionOnce()
            statusText = "You got $correctCount out of $answerCount questions right. Missed concepts were revisited during the session."
            speak(statusText, null)
            mediaSession?.isActive = false
            return
        }
        currentQuestion = next
        pickedIndex = null
        statusText = "Listen to the answers or select one on screen. Watch buttons: 1 / 2 / 3."
        updateMediaSession()
        val spokenSubject = when (next.languageTag) {
            "nl-NL" -> "Nederlands"
            "en-GB" -> "English"
            else -> next.subject
        }
        val optionWord = when (next.languageTag) {
            "nl-NL" -> "Optie"
            "en-GB" -> "Option"
            else -> "Antwortmöglichkeit"
        }
        val spokenQuestion = buildString {
            append(spokenSubject).append(". ")
            append(next.prompt).append(" ")
            next.options.forEachIndexed { index, option -> append("$optionWord ${index + 1}. ").append(option).append(". ") }
        }
        speak(spokenQuestion, onDone = {
            acceptingAnswers = true
            statusText = "Wähle 1, 2 oder 3 mit deiner Uhr."
        })
        // While the question is read, prepare both possible reactions so the answer feels instant.
        prefetchVoice(feedbackText(next, true), next.languageTag)
        prefetchVoice(feedbackText(next, false), next.languageTag)
    }

    private fun feedbackText(question: QuizQuestion, correct: Boolean): String {
        val answer = question.options.getOrNull(question.correctIndex).orEmpty()
        return when (question.languageTag) {
            "nl-NL" -> if (correct) {
                "Goed gedaan. Het juiste antwoord is: $answer. ${question.explanation}"
            } else {
                "Niet helemaal. Het juiste antwoord is: $answer. ${question.explanation} Ik stel deze vraag later opnieuw."
            }
            "en-GB" -> if (correct) {
                "Correct. The right answer is: $answer. ${question.explanation}"
            } else {
                "Not quite. The correct answer is: $answer. ${question.explanation} I'll ask about this again later."
            }
            else -> if (correct) {
                "Richtig. Die korrekte Antwort ist: $answer. ${question.explanation}"
            } else {
                "Nicht ganz. Die richtige Antwort ist: $answer. ${question.explanation} Ich frage später noch einmal danach."
            }
        }
    }

    private fun submitAnswer(index: Int) {
        val question = currentQuestion ?: return
        if (!started || !acceptingAnswers || finished || index !in 0..2) return

        acceptingAnswers = false
        answerCount += 1
        val correct = index == question.correctIndex
        pickedIndex = index
        studyStats.recordAnswer(correct)
        statsSnapshot = studyStats.snapshot()
        question.sourceId?.let { id -> Thread { studyRepository.reportAnswer(id, correct) }.start() }
        val feedback = feedbackText(question, correct)
        if (correct) {
            correctCount += 1
            statusText = feedback
        } else {
            statusText = feedback
            scheduledReviews.add(ScheduledReview(question, answerCount + 3))
        }
        speak(feedback, onDone = {
            handler.postDelayed({ if (started && !isFinishing && screenVisible) nextQuestion() }, 800L)
        })
    }

    private fun updateMediaSession() {
        val question = currentQuestion
        mediaSession?.setMetadata(
            MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, question?.prompt ?: "Kxko Cycling Quiz")
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, "Kxko Cycling Quiz")
                .build()
        )
        mediaSession?.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(
                    PlaybackStateCompat.ACTION_PLAY or
                        PlaybackStateCompat.ACTION_PAUSE or
                        PlaybackStateCompat.ACTION_PLAY_PAUSE or
                        PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
                        PlaybackStateCompat.ACTION_SKIP_TO_NEXT
                )
                .setState(PlaybackStateCompat.STATE_PLAYING, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1f)
                .build()
        )
    }

    private fun speak(text: String, onDone: (() -> Unit)? = null, languageTag: String? = currentQuestion?.languageTag) {
        val lang = languageTag ?: "de-DE"
        val token = ++speakToken
        retryVoiceText = text
        retryVoiceLanguage = lang
        retryVoiceCompletion = onDone
        voiceError = ""
        stopVoicePlayer()
        statusText = "Generating ElevenLabs voice…"
        Thread {
            val bytes = fetchVoice(text, lang)
            val errorDetail = lastVoiceError
            runOnUiThread {
                if (token != speakToken || isFinishing || !screenVisible) return@runOnUiThread
                if (bytes == null) {
                    voiceError = errorDetail.ifBlank { "Unknown ElevenLabs error. Please retry." }
                    statusText = "Voice failed; you can still select an answer. Retry voice if you want."
                    acceptingAnswers = true
                } else {
                    playVoice(bytes, onFail = { detail ->
                        voiceError = detail
                        statusText = "Voice playback failed; you can still select an answer."
                        acceptingAnswers = true
                    }, onDone = {
                        acceptingAnswers = true
                        voiceError = ""
                        retryVoiceText = null
                        retryVoiceLanguage = null
                        retryVoiceCompletion = null
                        onDone?.invoke()
                    })
                }
            }
        }.start()
    }

    private fun retryVoice() {
        val text = retryVoiceText ?: return
        val lang = retryVoiceLanguage ?: "de-DE"
        val completion = retryVoiceCompletion
        speak(text, completion, lang)
    }

    private fun fetchVoice(text: String, lang: String): ByteArray? {
        val key = "$lang|$text"
        synchronized(voiceCache) { voiceCache[key]?.let { return it } }
        val future = synchronized(voiceInflight) {
            voiceInflight.getOrPut(key) {
                voiceExecutor.submit(Callable<ByteArray?> {
                    // Maths written as $x^2$ is read out in words ("x zum Quadrat") instead of symbols.
                    val result = try { studyRepository.synthesize(MathNotation.speech(text, lang), lang).also { lastVoiceError = "" } } catch (error: Exception) { lastVoiceError = error.message ?: error.javaClass.simpleName; null }
                    if (result != null) synchronized(voiceCache) { voiceCache[key] = result }
                    synchronized(voiceInflight) { voiceInflight.remove(key) }
                    result
                })
            }
        }
        return try { future.get() } catch (error: Exception) { lastVoiceError = error.cause?.message ?: error.message ?: error.javaClass.simpleName; null }
    }

    private fun prefetchVoice(text: String, lang: String) {
        if (!aiVoiceEnabled || !studyLoaded || !screenVisible) return
        Thread { fetchVoice(text, lang) }.start()
    }

    private fun playVoice(bytes: ByteArray, onFail: (String) -> Unit, onDone: (() -> Unit)?) {
        try {
            val file = File(cacheDir, "kxko-voice-${++utteranceNumber}.wav")
            file.writeBytes(bytes)
            val player = MediaPlayer()
            voicePlayer = player
            player.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            player.setDataSource(file.absolutePath)
            player.setOnPreparedListener { it.start() }
            player.setOnCompletionListener { mp ->
                mp.release()
                if (voicePlayer === mp) voicePlayer = null
                file.delete()
                onDone?.invoke()
            }
            player.setOnErrorListener { mp, what, extra ->
                mp.release()
                if (voicePlayer === mp) voicePlayer = null
                file.delete()
                onFail("Android audio playback error (what=$what, extra=$extra).")
                true
            }
            player.prepareAsync()
        } catch (error: Exception) {
            stopVoicePlayer()
            onFail("Audio playback setup failed: ${error.message ?: error.javaClass.simpleName}")
        }
    }

    private fun stopVoicePlayer() {
        val player = voicePlayer ?: return
        voicePlayer = null
        try { player.stop() } catch (_: Exception) { }
        try { player.release() } catch (_: Exception) { }
    }

    private fun finishQuiz() {
        acceptingAnswers = false
        started = false
        finished = true
        pickedIndex = null
        recordSessionOnce()
        mediaSession?.isActive = false
        speakToken++
        stopVoicePlayer()
        statusText = "Session stopped. Your score was $correctCount out of $answerCount."
    }

    private fun recordSessionOnce() {
        if (sessionRecorded) return
        sessionRecorded = true
        studyStats.recordSession(answerCount, correctCount)
        statsSnapshot = studyStats.snapshot()
    }

    private fun resetQuiz() {
        finished = false
        pickedIndex = null
        started = false
        currentQuestion = null
        statusText = if (studyLoaded) "Deine gespeicherten Tests sind bereit. Starte nur im Stillstand." else "Melde dich an, um deine gespeicherten Tests zu laden. Starte nur im Stillstand."
        answerCount = 0
        correctCount = 0
        scheduledReviews.clear()
        remainingQuestions.clear()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        mediaSession?.isActive = false
        mediaSession?.release()
        mediaSession = null
        speakToken++
        stopVoicePlayer()
        voiceExecutor.shutdownNow()
        super.onDestroy()
    }
}
