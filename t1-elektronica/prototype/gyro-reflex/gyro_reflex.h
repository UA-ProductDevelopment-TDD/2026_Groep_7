/**
 * gyro_reflex.h — Zelfstandige PD gyro-reflex + adaptieve stabilisatie voor Bittle X (BiBoard V1).
 *
 * Ontworpen voor t1-elektronica (Ben) om in OpenCatEsp32 aan te haken zodra de standaard
 * OpenCat-gyro-balans (commando `g`) in de praktijk onvoldoende blijkt bij snelle Krachtschouder-gangen.
 *
 * Veiligheidsconventies (uit _config/veiligheid-robot.md en app/web/platform/gait.js):
 *   - Jointnummers: 8-11 = schouders, 12-15 = knieen (0 = hoofd doet niet mee).
 *   - Team-nul robothoeken (D009): 0 = gestrekt omlaag; schouder + = voet naar achter;
 *     knie + = onderbeen naar voor.
 *   - Harde veiligheidsgrenzen (GANG_BOUNDS):
 *       voorschouders : -120 .. +75 deg
 *       achterschouders: -75 .. +120 deg
 *       knieen         : -75 .. +120 deg
 *       absoluut max   : +-125 deg
 *
 * LET OP: Exacte mapping van servo-index 8..11 naar links/rechts/voor/achter in de lokale
 * OpenCatEsp32-broncode is [ONBEKEND] in deze repo -> controleer `JOINT_IS_FRONT` en
 * `JOINT_IS_LEFT` hieronder tegen `src/OpenCat.h` / `joint-pins-biboard-v1-bittle-x.md` voor het flashen!
 */
#pragma once

#include <math.h>
#include <stdint.h>

namespace bittle_reflex {

struct Config {
  // PD-gains (graden schoudercorrectie per graad kanteling / per deg/s)
  // Start veilig en laag; bouw op na een test op de standaard (poten vrij van de grond).
  float kp_pitch = 0.35f;        // neus omlaag (+pitch) -> voeten naar voor (schouder negatief)
  float kd_pitch = 0.03f;        // demping op snelle pitch-schok
  float kp_roll  = 0.25f;        // linkerkant omhoog (+roll) -> links +, rechts -
  float kd_roll  = 0.02f;        // demping op snelle roll-schok

  // Filter & begrenzing
  float deadband_deg      = 1.5f;   // kleine IMU-ruis negeren (voorkomt trillen)
  float deriv_alpha       = 0.25f;  // laagdoorlaatfilter op d(angle)/dt (0..1)
  float max_corr_deg      = 18.0f;  // maximale reflex-correctie per schouder

  // Adaptieve stabilisatie (snelheid/pas terugschroeven bij grote kanteling)
  float caution_tilt_deg  = 15.0f;  // vanaf hier gaat speed_scale omlaag
  float min_speed_scale   = 0.55f;  // minimale cadans-schaal tijdens opvangen
  float fall_tilt_deg     = 50.0f;  // boven 50 deg -> noodstop / gevallen
};

struct Output {
  float joints[8];      // Gecorrigeerde & geklemde robothoeken voor joints 8..15
  float speed_scale;    // 0.55 .. 1.00 (optioneel gebruiken om frame-interval te verlengen bij waggelen)
  bool  recovering;     // true als kanteling > caution_tilt_deg
  bool  fell;           // true als |roll| of |pitch| > fall_tilt_deg (stop skill / ga naar kbalance)
};

// Joint-indeling voor array index 0..7 (= OpenCat servo-index 8..15).
// CONTROLEER tegen je eigen OpenCatEsp32 `OpenCat.h` voor het flashen!
// Standaard OpenCat Bittle-volgorde (8=LV sch, 9=RV sch, 10=RA sch, 11=LA sch): [ONBEKEND, verifieer!]
static constexpr bool JOINT_IS_SHOULDER[8] = {true,  true,  true,  true,  false, false, false, false};
static constexpr bool JOINT_IS_FRONT[8]    = {true,  true,  false, false, true,  true,  false, false};
static constexpr bool JOINT_IS_LEFT[8]     = {true,  false, false, true,  true,  false, false, true};

class Controller {
 public:
  explicit Controller(const Config& cfg = Config()) : cfg_(cfg) {}

  void reset() {
    prev_roll_ = 0.0f;
    prev_pitch_ = 0.0f;
    d_roll_f_ = 0.0f;
    d_pitch_f_ = 0.0f;
    initialized_ = false;
  }

  /**
   * Roep aan op ~50-100 Hz (lokaal op BiBoard V1) met de huidige IMU-hoeken en de gewenste
   * skill-doelhoeken voor joints 8..15 (in robothoeken / graden).
   */
  Output update(float roll_deg, float pitch_deg, float dt_s, const float target_8_to_15[8]) {
    Output out{};
    out.speed_scale = 1.0f;
    out.recovering = false;
    out.fell = (fabsf(roll_deg) > cfg_.fall_tilt_deg) || (fabsf(pitch_deg) > cfg_.fall_tilt_deg);

    if (!initialized_ || dt_s <= 1e-4f || dt_s > 0.25f) {
      prev_roll_ = roll_deg;
      prev_pitch_ = pitch_deg;
      d_roll_f_ = 0.0f;
      d_pitch_f_ = 0.0f;
      initialized_ = true;
    } else {
      float dr = (roll_deg - prev_roll_) / dt_s;
      float dp = (pitch_deg - prev_pitch_) / dt_s;
      d_roll_f_  += cfg_.deriv_alpha * (dr - d_roll_f_);
      d_pitch_f_ += cfg_.deriv_alpha * (dp - d_pitch_f_);
      prev_roll_ = roll_deg;
      prev_pitch_ = pitch_deg;
    }

    // Dode zone rond 0 zodat de servo's niet gaan brommen op IMU-ruis
    float r_err = applyDeadband(roll_deg, cfg_.deadband_deg);
    float p_err = applyDeadband(pitch_deg, cfg_.deadband_deg);

    // Reflex-termen (zelfde tekenconventie als dev-tools/gait_lab.py Sim.reflex):
    //   +pitch (neus omlaag) -> schouders negatief (voeten naar voor onder het zwaartepunt)
    //   +roll  (links omhoog) -> links +, rechts -
    float corr_pitch = -(cfg_.kp_pitch * p_err + cfg_.kd_pitch * d_pitch_f_);
    float corr_roll  =  (cfg_.kp_roll  * r_err + cfg_.kd_roll  * d_roll_f_);

    // Adaptieve snelheidsschaal bij forse kanteling
    float max_tilt = fmaxf(fabsf(roll_deg), fabsf(pitch_deg));
    if (max_tilt > cfg_.caution_tilt_deg) {
      out.recovering = true;
      float frac = (max_tilt - cfg_.caution_tilt_deg) / fmaxf(1.0f, cfg_.fall_tilt_deg - cfg_.caution_tilt_deg);
      if (frac > 1.0f) frac = 1.0f;
      out.speed_scale = 1.0f - frac * (1.0f - cfg_.min_speed_scale);
    }

    for (int i = 0; i < 8; ++i) {
      float angle = target_8_to_15[i];
      if (!out.fell && JOINT_IS_SHOULDER[i]) {
        float c = corr_pitch + (JOINT_IS_LEFT[i] ? corr_roll : -corr_roll);
        if (c >  cfg_.max_corr_deg) c =  cfg_.max_corr_deg;
        if (c < -cfg_.max_corr_deg) c = -cfg_.max_corr_deg;
        angle += c;
      }
      out.joints[i] = clampSafe(i, angle);
    }
    return out;
  }

  Config& config() { return cfg_; }

 private:
  Config cfg_;
  float prev_roll_ = 0.0f;
  float prev_pitch_ = 0.0f;
  float d_roll_f_ = 0.0f;
  float d_pitch_f_ = 0.0f;
  bool initialized_ = false;

  static float applyDeadband(float v, float db) {
    if (fabsf(v) <= db) return 0.0f;
    return (v > 0.0f) ? (v - db) : (v + db);
  }

  static float clampSafe(int i, float v) {
    float lo = -75.0f, hi = 120.0f;
    if (JOINT_IS_SHOULDER[i] && JOINT_IS_FRONT[i]) {
      lo = -120.0f;
      hi = 75.0f;
    }
    if (v < lo) v = lo;
    if (v > hi) v = hi;
    if (v < -125.0f) v = -125.0f;
    if (v >  125.0f) v =  125.0f;
    return v;
  }
};

}  // namespace bittle_reflex
