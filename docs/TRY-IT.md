# Try ReadProof in 5 minutes

You need MetaMask in a desktop browser. Everything runs on GenLayer Studio with free test GEN, so nothing costs real
money.

**Site:** https://readproof-bars26.vercel.app

## 1. Connect

1. Open the site and press **Connect** (top right). MetaMask asks to add the GenLayer Studio network: accept it.
2. Press **Test GEN** in the header. Your wallet gets 50 test GEN.

## 2. Look at a real show (no wallet needed)

In **Check a show's episodes**, pick **Podnews Daily · Gamut**, or paste the RSS feed of any podcast you listen to. You
see its latest episodes, whether Apple lists them, the transcript, and where a sponsor is named. Shows that publish
transcripts work best.

## 3. Book reads as a sponsor

1. Press **Book reads**.
2. Pick **ReadProof demo show** from the list. It is a small test feed with two episodes and a made-up sponsor,
   "Lumen Notes".
3. Choose **GEN** as the currency. Keep the default dates, a price of **0.1** and **3** reads.
4. Send it. MetaMask asks twice: once to deposit the GEN, once to open the deal. The validators check the feed. This
   takes about a minute.

## 4. Submit the episode as the show

1. In **Check a show's episodes**, paste the demo show's feed:
   `https://raw.githubusercontent.com/bars26/genlayer-readproof/v2-escrow/docs/demo-feed/feed.xml`
2. Under **Episode 1**, press the button that starts with **Your deal** (brand Lumen Notes). Every validator reads the feed and the transcript, and checks the
   sponsor read and both talking points.
3. The read comes back **DELIVERED** and its price is reserved.
4. Try **Episode 2** too: it is refused, because one talking point is missing from the read.

## 5. The next day: confirm

After one day (the survival period), open your deal and press **Confirm**. The validators make the whole ruling again
on the episode as it is published now. If it still stands, the show is paid at the wallet its feed declares.

## Something went wrong?

Open an issue at https://github.com/bars26/genlayer-readproof/issues with your transaction hash. Every transaction
is public on the [Studio explorer](https://explorer-studio.genlayer.com/address/0xeEECd1f439A114005A004a615b37313965237774).
